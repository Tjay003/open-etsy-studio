import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  assertZeroMetadataAndC2PA,
  buildListingExportZip,
  cleanUploadedPhoto,
  findJpegMetadataSegments,
  inspectImageMetadata,
  prepareEvidenceSheet,
  sanitizeImageBuffer,
  ValidationError,
  writeListingXlsx,
} from "@open-etsy-studio/core";

const coreRequire = createRequire(new URL("../../packages/core/package.json", import.meta.url));
const sharp = coreRequire("sharp") as any;
const JSZip = coreRequire("jszip") as any;

function injectJpegSegment(jpeg: Buffer, marker: number, payload: Buffer): Buffer {
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = marker;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]);
}

async function makeBaseJpeg(color = { r: 210, g: 165, b: 120 }, size = 64): Promise<Buffer> {
  return sharp({
    create: { width: size, height: size, channels: 3, background: color },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe("image metadata scrubber & forensics", () => {
  it("detects EXIF, XMP trainedAlgorithmicMedia, and C2PA/JUMBF and strips them completely", async () => {
    let dirty = await makeBaseJpeg();
    dirty = injectJpegSegment(dirty, 0xe1, Buffer.from("Exif\x00\x00FAKEEXIFDATA"));
    dirty = injectJpegSegment(
      dirty,
      0xe1,
      Buffer.from("http://ns.adobe.com/xap/1.0/\x00<xmp>trainedAlgorithmicMedia</xmp>")
    );
    dirty = injectJpegSegment(dirty, 0xeb, Buffer.from("jumb\x00c2pa manifest bytes"));

    const before = await inspectImageMetadata(dirty);
    expect(before.hasExif).toBe(true);
    expect(before.hasXmp).toBe(true);
    expect(before.hasAIProvenance).toBe(true);
    expect(before.hasC2PA).toBe(true);
    expect(before.totalMetadataBytes).toBeGreaterThan(0);

    const { sanitized_buffer, audit } = await sanitizeImageBuffer(dirty, { format: "jpeg" });
    expect(audit.clean_verified).toBe(true);
    expect(audit.after_metadata_bytes).toBe(0);
    expect(findJpegMetadataSegments(sanitized_buffer)).toEqual([]);
    await expect(assertZeroMetadataAndC2PA(sanitized_buffer)).resolves.toBeUndefined();
  });

  it("rejects non-image payloads and cleans valid PNG buffers", async () => {
    await expect(cleanUploadedPhoto(Buffer.from("not an image"))).rejects.toThrow(
      ValidationError
    );

    const png = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 20, g: 120, b: 90, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const cleaned = await cleanUploadedPhoto(png);
    expect(cleaned.ext).toBe("png");
    expect(cleaned.contentType).toBe("image/png");
    await expect(assertZeroMetadataAndC2PA(cleaned.buffer)).resolves.toBeUndefined();
  });
});

describe("48-tile evidence contact sheet", () => {
  it("caps at 48 tiles, orders REF then SIZE first, and produces valid JPEG dimensions", async () => {
    const sample = await makeBaseJpeg({ r: 100, g: 140, b: 180 }, 40);
    const images = Array.from({ length: 52 }, (_, i) => ({
      id: `img-${i + 1}`,
      role: (i % 3 === 0 ? "description" : i % 3 === 1 ? "main" : "variation") as
        | "description"
        | "main"
        | "variation",
      sort_index: i,
      buffer: sample,
    }));

    const sheet = await prepareEvidenceSheet({
      productId: "prod-1",
      images,
      referenceImageId: "img-50",
      sizingImageIds: ["img-45"],
      allowRemoteFetch: false,
    });

    expect(sheet.manifest.total_images).toBe(48);
    expect(sheet.width).toBe(6 * 300);
    expect(sheet.height).toBe(8 * 300);
    expect(sheet.tileSize).toBe(300);
    expect(sheet.columns).toBe(6);
    expect(sheet.manifest.images[0].id).toBe("img-50");
    expect(sheet.manifest.images[0].reference).toBe(true);
    expect(sheet.manifest.images[1].id).toBe("img-45");
    expect(sheet.manifest.images[1].sizing).toBe(true);

    const meta = await sharp(sheet.contactSheetBuffer).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(1800);
    expect(meta.height).toBe(2400);
  });

  it("uses adaptive high-res tiles for small/medium galleries, builds detailSheet, and dedupes near-identical >12", async () => {
    const sample = await makeBaseJpeg({ r: 100, g: 140, b: 180 }, 64);

    // 4 tiles -> 2x2 @ 768px = 1536x1536
    const four = await prepareEvidenceSheet({
      productId: "prod-4",
      images: Array.from({ length: 4 }, (_, i) => ({
        id: `a-${i + 1}`,
        role: "main" as const,
        sort_index: i,
        buffer: sample,
      })),
      allowRemoteFetch: false,
    });
    expect(four.columns).toBe(2);
    expect(four.tileSize).toBe(768);
    expect(four.width).toBe(1536);
    expect(four.height).toBe(1536);

    // 9 tiles -> 3x3 @ 512px = 1536x1536 + detail sheet with REF & SIZE
    const nine = await prepareEvidenceSheet({
      productId: "prod-9",
      images: Array.from({ length: 9 }, (_, i) => ({
        id: `b-${i + 1}`,
        role: "main" as const,
        sort_index: i,
        buffer: sample,
      })),
      referenceImageId: "b-1",
      sizingImageIds: ["b-4"],
      includeDetailSheet: true,
      allowRemoteFetch: false,
    });
    expect(nine.columns).toBe(3);
    expect(nine.tileSize).toBe(512);
    expect(nine.width).toBe(1536);
    expect(nine.height).toBe(1536);
    expect(nine.detailSheetBuffer).toBeDefined();
    expect(nine.detailSheetTilePositions).toContain(1);
    expect(nine.detailSheetTilePositions).toContain(2);

    // Dedupes identical images when >12 while keeping REF and SIZE
    const dupes = await prepareEvidenceSheet({
      productId: "prod-dup",
      images: Array.from({ length: 16 }, (_, i) => ({
        id: `d-${i + 1}`,
        role: "main" as const,
        sort_index: i,
        buffer: sample,
      })),
      referenceImageId: "d-1",
      sizingImageIds: ["d-15"],
      dedupeNearIdentical: true,
      allowRemoteFetch: false,
    });
    expect(dupes.dedupedCount).toBeGreaterThan(0);
    expect(dupes.manifest.total_images).toBeLessThan(16);
    expect(dupes.manifest.images.some((e) => e.id === "d-1")).toBe(true);
    expect(dupes.manifest.images.some((e) => e.id === "d-15")).toBe(true);
  });
});

describe("listing export ZIP & XLSX", () => {
  it("bundles listing.xlsx + clean photos and excludes dirty JPEGs carrying metadata", async () => {
    const clean = await makeBaseJpeg({ r: 200, g: 180, b: 150 }, 24);
    const { sanitized_buffer: verifiedClean } = await sanitizeImageBuffer(clean, { format: "jpeg" });
    const dirty = injectJpegSegment(clean, 0xe1, Buffer.from("Exif\x00\x00GPS"));

    const result = await buildListingExportZip(
      [
        {
          productId: "p1",
          itemNumber: 1,
          folderName: "001-walnut-lamp",
          title: "Walnut Desk Lamp",
          description: "Solid walnut desk lamp.",
          tags: ["walnut desk lamp"],
          price: "49.99",
          category: "Home & Living > Lighting > Table Lamps",
          copyApproved: true,
          shopName: "Timber Studio",
          photos: [
            {
              variantId: "v1",
              position: 1,
              fileName: "01-main.jpg",
              storagePath: "/clean.jpg",
              altText: "Walnut Desk Lamp – main photo",
            },
            {
              variantId: "v2",
              position: 2,
              fileName: "02-dirty.jpg",
              storagePath: "/dirty.jpg",
              altText: "Walnut Desk Lamp – photo 2",
            },
          ],
        },
      ],
      {
        mode: "single",
        fetchBytes: async (p) => (p === "/clean.jpg" ? verifiedClean : dirty),
        writeXlsx: writeListingXlsx,
      }
    );

    expect(result.fileName).toBe("listing-001-walnut-lamp.zip");
    expect(result.photoCount).toBe(1);
    expect(result.missingPhotos).toBe(1);
    expect(result.notes.some((n) => n.includes("photo metadata"))).toBe(true);

    const zip = await JSZip.loadAsync(result.bytes);
    expect(zip.file("listing.xlsx")).not.toBeNull();
    expect(zip.file("images/01-main.jpg")).not.toBeNull();
    expect(zip.file("images/02-dirty.jpg")).toBeNull();
    expect(zip.file("export-notes.txt")).not.toBeNull();
  });
});
