import sharp, { type Metadata, type OutputInfo, type SharpOptions } from "sharp";
import { ValidationError } from "./errors.js";
import { parseJpegSegments } from "./jpeg-metadata.js";
import { sniffImageType } from "./uploaded-image.js";
import { MAX_UPLOAD_BYTES, OVERSIZE_UPLOAD_MESSAGE } from "./single-file-upload.js";
export * from "./image-metadata-types.js";
import {
  type SupportedImageFormat,
  type SanitizeImageOptions,
  type ScrubAuditMarker,
  type DetailedImageInspection,
  type ScrubAudit,
  type SanitizedImageResult,
  formatBytes,
  mimeTypeForFormat,
} from "./image-metadata-types.js";

/**
 * Every sharp() call caps decoded size at 40 MP to guard against decompression bombs.
 */
export const MAX_INPUT_PIXELS = 40_000_000;
const SHARP_LIMITS: SharpOptions = {
  limitInputPixels: MAX_INPUT_PIXELS,
  failOn: "error",
};

const FORBIDDEN_SIGNATURES = [
  "c2pa",
  "caBX",
  "jumb",
  "JUMBF",
  "trainedAlgorithmicMedia",
  "compositeWithTrainedAlgorithmicMedia",
  "ContentCredentials",
  "OpenAI",
  "gpt-image",
  "DALL-E",
  "Google AI",
  "Made with Google AI",
];

/**
 * Inspects a binary buffer for container metadata markers (EXIF, XMP, IPTC, ICC,
 * C2PA/JUMBF APP11/caBX/C2PA, and PNG text chunks).
 */
export async function inspectImageMetadata(
  buffer: Buffer
): Promise<DetailedImageInspection> {
  let sharpMeta: Metadata | undefined;
  try {
    sharpMeta = await sharp(buffer, SHARP_LIMITS).metadata();
  } catch {
    // Still parse container segments manually for forensics.
  }

  const format = detectContainerFormat(buffer, sharpMeta?.format);
  const width = sharpMeta?.width ?? 0;
  const height = sharpMeta?.height ?? 0;

  let hasC2PA = false;
  let hasAIProvenance = false;
  let hasExif = Boolean(sharpMeta?.exif);
  let hasXmp = Boolean(sharpMeta?.xmp);
  let hasIptc = Boolean(sharpMeta?.iptc);
  let hasIcc = Boolean(sharpMeta?.icc);
  let hasPngText = false;
  let totalMetadataBytes = 0;

  const detected_chunks: string[] = [];
  const markers: ScrubAuditMarker[] = [];

  if (format === "jpeg") {
    const segments = parseJpegSegments(buffer);
    for (const seg of segments) {
      totalMetadataBytes += seg.length;
      if (seg.marker === 0xeb) {
        hasC2PA = true;
        detected_chunks.push("C2PA APP11");
      } else if (seg.marker === 0xe1) {
        const str = Buffer.from(
          seg.data.buffer,
          seg.data.byteOffset,
          seg.data.byteLength
        ).toString("latin1");
        if (str.startsWith("Exif\x00\x00")) {
          hasExif = true;
          detected_chunks.push("EXIF");
        } else if (str.includes("http://ns.adobe.com/xap/1.0/")) {
          hasXmp = true;
          if (
            str.includes("trainedAlgorithmicMedia") ||
            str.includes("compositeWithTrainedAlgorithmicMedia")
          ) {
            hasAIProvenance = true;
            detected_chunks.push("XMP trainedAlgorithmicMedia");
          } else {
            detected_chunks.push("XMP");
          }
        }
      } else if (seg.marker === 0xed) {
        hasIptc = true;
        detected_chunks.push("IPTC");
      } else if (seg.marker === 0xe2) {
        hasIcc = true;
        detected_chunks.push("ICC");
      }
    }
  } else if (format === "png") {
    const chunks = parsePngChunks(buffer);
    for (const c of chunks) {
      if (["IHDR", "IDAT", "IEND", "PLTE"].includes(c.type)) continue;

      totalMetadataBytes += c.length + 12;

      if (c.type === "caBX") {
        hasC2PA = true;
        detected_chunks.push("C2PA caBX");
      } else if (["tEXt", "iTXt", "zTXt"].includes(c.type)) {
        hasPngText = true;
        const textStr = c.data.toString("latin1");
        if (
          textStr.includes("trainedAlgorithmicMedia") ||
          textStr.includes("compositeWithTrainedAlgorithmicMedia")
        ) {
          hasAIProvenance = true;
          detected_chunks.push("XMP trainedAlgorithmicMedia");
        } else {
          detected_chunks.push(c.type);
        }
      } else if (c.type === "eXIf") {
        hasExif = true;
        detected_chunks.push("eXIf");
      } else if (c.type === "iCCP") {
        hasIcc = true;
        detected_chunks.push("iCCP");
      }
    }
  } else if (format === "webp") {
    const riffChunks = parseWebpChunks(buffer);
    for (const rc of riffChunks) {
      if (["VP8 ", "VP8L", "VP8X", "ANIM", "ANMF"].includes(rc.type)) continue;

      totalMetadataBytes += rc.length + 8;
      if (rc.type === "C2PA") {
        hasC2PA = true;
        detected_chunks.push("C2PA RIFF");
      } else if (rc.type === "EXIF") {
        hasExif = true;
        detected_chunks.push("EXIF");
      } else if (rc.type === "XMP ") {
        hasXmp = true;
        const xmpStr = rc.data.toString("utf-8");
        if (
          xmpStr.includes("trainedAlgorithmicMedia") ||
          xmpStr.includes("compositeWithTrainedAlgorithmicMedia")
        ) {
          hasAIProvenance = true;
          detected_chunks.push("XMP trainedAlgorithmicMedia");
        } else {
          detected_chunks.push("XMP");
        }
      } else if (rc.type === "ICCP") {
        hasIcc = true;
        detected_chunks.push("ICCP");
      }
    }
  }

  const ascii = buffer.toString("latin1");
  if (
    ascii.includes("trainedAlgorithmicMedia") ||
    ascii.includes("compositeWithTrainedAlgorithmicMedia")
  ) {
    hasAIProvenance = true;
  }
  if (
    ascii.includes("c2pa") ||
    ascii.includes("caBX") ||
    ascii.includes("jumb") ||
    ascii.includes("JUMBF")
  ) {
    hasC2PA = true;
  }

  if (hasC2PA) {
    const c2paBytes = extractSegmentSize(buffer, format, ["caBX", "C2PA", 0xeb]);
    markers.push({
      name: format === "png" ? "C2PA caBX" : "C2PA / JUMBF manifest",
      detail:
        format === "jpeg"
          ? "JPEG APP11 0xFFEB"
          : format === "png"
            ? "PNG caBX chunk"
            : "WebP C2PA RIFF",
      before: c2paBytes > 0 ? `Found ${formatBytes(c2paBytes)}` : "Found C2PA box",
      beforeBytes: c2paBytes,
      status: "danger",
      after: "Stripped",
    });
  }

  if (hasAIProvenance || hasXmp) {
    const xmpBytes = extractSegmentSize(buffer, format, ["iTXt", "XMP ", 0xe1]);
    markers.push({
      name: "XMP DigitalSourceType",
      detail: hasAIProvenance ? "trainedAlgorithmicMedia" : "Embedded XMP packet",
      before: xmpBytes > 0 ? `Found ${formatBytes(xmpBytes)}` : "Present",
      beforeBytes: xmpBytes,
      status: hasAIProvenance ? "danger" : "warning",
      after: "Stripped",
    });
  }

  if (hasExif) {
    const exifBytes = extractSegmentSize(buffer, format, ["eXIf", "EXIF", 0xe1]);
    markers.push({
      name: "EXIF",
      detail: "Software, Camera, Orientation tags",
      before: exifBytes > 0 ? `Found ${formatBytes(exifBytes)}` : "Found EXIF",
      beforeBytes: exifBytes,
      status: "warning",
      after: "Stripped",
    });
  }

  if (hasIptc) {
    const iptcBytes = extractSegmentSize(buffer, format, [0xed]);
    markers.push({
      name: "IPTC",
      detail: "Credit, Source, Copyright IRB",
      before: iptcBytes > 0 ? `Found ${formatBytes(iptcBytes)}` : "Found IPTC",
      beforeBytes: iptcBytes,
      status: "warning",
      after: "Stripped",
    });
  }

  if (hasIcc) {
    markers.push({
      name: "ICC profile",
      detail: "Embedded color profile to sRGB",
      before: "Embedded ICC",
      status: "warning",
      after: "Clean sRGB",
    });
  }

  if (format === "png" && hasPngText) {
    markers.push({
      name: "PNG text chunks (tEXt/iTXt/zTXt)",
      detail: "Parameters, Generator info",
      before: "Found text chunks",
      status: "warning",
      after: "Stripped",
    });
  }

  if (markers.length === 0) {
    markers.push({
      name: "Container metadata",
      detail: "Standard structural chunks only",
      before: "None",
      status: "none",
      after: "None",
    });
  }

  return {
    format,
    width,
    height,
    hasC2PA,
    hasAIProvenance,
    hasExif,
    hasXmp,
    hasIptc,
    hasIcc,
    hasPngText,
    totalMetadataBytes: Math.max(
      totalMetadataBytes,
      markers.reduce((acc, m) => acc + (m.beforeBytes ?? 0), 0)
    ),
    detected_chunks: Array.from(new Set(detected_chunks)),
    markers,
  };
}

/**
 * Deterministically strips all metadata from an image buffer by decoding to raw
 * uncompressed sRGB pixels and re-encoding into a clean container.
 */
export async function sanitizeImageBuffer(
  inputBuffer: Buffer,
  options: SanitizeImageOptions = {}
): Promise<SanitizedImageResult> {
  const beforeInspection = await inspectImageMetadata(inputBuffer);

  let targetFormat: SupportedImageFormat;
  if (!options.format || options.format === "keep") {
    targetFormat =
      beforeInspection.format === "unknown" ? "jpeg" : beforeInspection.format;
  } else {
    targetFormat = options.format;
  }

  const quality = options.quality ?? 95;

  let pipeline = sharp(inputBuffer, SHARP_LIMITS).rotate().toColorspace("srgb");

  if (options.width || options.height) {
    pipeline = pipeline.resize(options.width, options.height, {
      fit: "inside",
      withoutEnlargement: true,
    });
  }

  let decoded: { data: Buffer; info: OutputInfo };
  try {
    decoded = await pipeline.raw().toBuffer({ resolveWithObject: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      /pixel limit/i.test(reason)
        ? `Image is larger than ${MAX_INPUT_PIXELS / 1_000_000} megapixels`
        : "Image could not be decoded"
    );
  }
  const { data, info } = decoded;

  const encoder = sharp(data, {
    ...SHARP_LIMITS,
    raw: {
      width: info.width,
      height: info.height,
      channels: info.channels,
    },
  });

  let sanitized_buffer: Buffer;
  switch (targetFormat) {
    case "png":
      sanitized_buffer = await encoder.png({ compressionLevel: 9 }).toBuffer();
      break;
    case "webp":
      sanitized_buffer = await encoder.webp({ quality }).toBuffer();
      break;
    case "jpeg":
    default:
      sanitized_buffer = await encoder.jpeg({ quality, mozjpeg: true }).toBuffer();
      break;
  }

  const afterInspection = await inspectImageMetadata(sanitized_buffer);
  const cleanVerified =
    !afterInspection.hasC2PA &&
    !afterInspection.hasAIProvenance &&
    !afterInspection.hasExif &&
    !afterInspection.hasXmp &&
    !afterInspection.hasIptc &&
    !afterInspection.hasPngText &&
    afterInspection.detected_chunks.length === 0;

  const audit: ScrubAudit = {
    clean_verified: cleanVerified,
    before_size_bytes: inputBuffer.length,
    after_size_bytes: sanitized_buffer.length,
    before_metadata_bytes: beforeInspection.totalMetadataBytes,
    after_metadata_bytes: 0,
    input_format: beforeInspection.format,
    output_format: targetFormat,
    width: info.width,
    height: info.height,
    detected_chunks: beforeInspection.detected_chunks,
    markers: beforeInspection.markers,
    method: `Decoded to raw sRGB pixels, then encoded into a brand-new ${targetFormat.toUpperCase()} with no metadata carried over. Output re-inspected before storage.`,
  };

  return { sanitized_buffer, audit };
}

export const HEIC_UPLOAD_MESSAGE =
  "HEIC photos are not supported. Save the photo as JPEG or PNG, then upload it again.";

/**
 * Cleans an uploaded/imported photo: strips GPS, camera, EXIF, XMP, and C2PA
 * metadata, auto-orients, and keeps JPEG/PNG/WebP format.
 */
export async function cleanUploadedPhoto(
  input: Buffer | Uint8Array
): Promise<{
  buffer: Buffer;
  contentType: string;
  ext: string;
  audit: ScrubAudit;
}> {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const type = sniffImageType(buffer);
  if (type === "image/heic") throw new ValidationError(HEIC_UPLOAD_MESSAGE);
  if (!type) throw new ValidationError("Unsupported image format. Use JPEG, PNG, WebP, AVIF, or GIF.");

  const keep: SupportedImageFormat =
    type === "image/jpeg" ? "jpeg" : type === "image/png" ? "png" : "webp";
  const attempts = [
    { format: keep, quality: 92 },
    { format: "webp", quality: 80 },
    { format: "webp", quality: 60 },
  ] as const;

  for (const { format, quality } of attempts) {
    const { sanitized_buffer, audit } = await sanitizeImageBuffer(buffer, {
      format,
      quality,
    });
    if (sanitized_buffer.length <= MAX_UPLOAD_BYTES) {
      return {
        buffer: sanitized_buffer,
        contentType: mimeTypeForFormat(format),
        ext: format === "jpeg" ? "jpg" : format,
        audit,
      };
    }
  }
  throw new ValidationError(OVERSIZE_UPLOAD_MESSAGE);
}

/**
 * Asserts that an image buffer contains zero EXIF, XMP, IPTC, ICC, or C2PA provenance signatures.
 * Throws an Error if any metadata or provenance signature is detected.
 */
export async function assertZeroMetadataAndC2PA(buffer: Buffer): Promise<void> {
  const meta = await sharp(buffer, SHARP_LIMITS).metadata();

  if (meta.exif || meta.xmp || meta.iptc || meta.icc || meta.comments?.length) {
    throw new Error("Sanitized Asset leaked EXIF, XMP, IPTC, ICC, or comment metadata");
  }

  const ascii = buffer.toString("latin1");
  for (const sig of FORBIDDEN_SIGNATURES) {
    if (ascii.includes(sig)) {
      throw new Error(`Sanitized Asset leaked forbidden provenance signature: ${sig}`);
    }
  }
}

function detectContainerFormat(
  buf: Buffer,
  sharpFormat?: string
): "jpeg" | "png" | "webp" | "unknown" {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return "jpeg";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "png";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  if (sharpFormat === "jpeg" || sharpFormat === "png" || sharpFormat === "webp") {
    return sharpFormat;
  }
  return "unknown";
}

interface PngChunk {
  type: string;
  length: number;
  data: Buffer;
}

function parsePngChunks(buf: Buffer): PngChunk[] {
  const chunks: PngChunk[] = [];
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;

    chunks.push({
      type,
      length: len,
      data: buf.subarray(dataStart, dataEnd),
    });

    offset = dataEnd + 4;
    if (type === "IEND") break;
  }

  return chunks;
}

interface WebpChunk {
  type: string;
  length: number;
  data: Buffer;
}

function parseWebpChunks(buf: Buffer): WebpChunk[] {
  const chunks: WebpChunk[] = [];
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const type = buf.subarray(offset, offset + 4).toString("ascii");
    const len = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.length) break;

    chunks.push({
      type,
      length: len,
      data: buf.subarray(dataStart, dataEnd),
    });

    offset = dataEnd + (len % 2 === 1 ? 1 : 0);
  }

  return chunks;
}

function extractSegmentSize(
  buf: Buffer,
  format: "jpeg" | "png" | "webp" | "unknown",
  types: (string | number)[]
): number {
  if (format === "jpeg") {
    const segs = parseJpegSegments(buf);
    let size = 0;
    for (const s of segs) {
      if (types.includes(s.marker)) size += s.length;
    }
    return size;
  }
  if (format === "png") {
    const chunks = parsePngChunks(buf);
    let size = 0;
    for (const c of chunks) {
      if (types.includes(c.type)) size += c.length + 12;
    }
    return size;
  }
  if (format === "webp") {
    const chunks = parseWebpChunks(buf);
    let size = 0;
    for (const rc of chunks) {
      if (types.includes(rc.type)) size += rc.length + 8;
    }
    return size;
  }
  return 0;
}
