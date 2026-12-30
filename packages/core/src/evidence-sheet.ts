import crypto from "node:crypto";
import sharp, { type OverlayOptions } from "sharp";
import type { ImageRole } from "./domain/etsy-rules.js";
import type { AssetStore } from "./asset-store.js";
import { downloadRemoteImage } from "./image-fetch.js";
import { runPool } from "./run-pool.js";

sharp.cache(false);

export const EVIDENCE_LAYOUT_VERSION = 2;

export interface EvidenceImageInput {
  id: string;
  role: ImageRole;
  sort_index?: number;
  local_path?: string | null;
  remote_url?: string | null;
  variation_name?: string | null;
  buffer?: Buffer;
}

export interface PrepareEvidenceSheetOptions {
  images: EvidenceImageInput[];
  assetStore?: AssetStore;
  referenceImageId?: string | null;
  sizingImageIds?: string[];
  includeTileBuffers?: boolean;
  dedupeNearIdentical?: boolean;
  includeDetailSheet?: boolean;
  productId?: string;
  allowRemoteFetch?: boolean;
}

export interface EvidenceManifestImageEntry {
  position: number; // 1-based
  id: string;
  role: ImageRole;
  variation_name?: string | null;
  reference: boolean;
  sizing: boolean;
  local_path?: string | null;
  remote_url?: string | null;
}

export interface EvidenceSheetResult {
  contactSheetBuffer: Buffer;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  tileSize: number;
  columns: number;
  dedupedCount?: number;
  detailSheetBuffer?: Buffer;
  detailSheetTilePositions?: number[];
  manifest: {
    schema_version: number;
    product_id?: string;
    reference_image_id?: string | null;
    total_images: number;
    images: EvidenceManifestImageEntry[];
  };
  tileBuffers?: Array<{ position: number; id: string; buffer: Buffer }>;
}

const EVIDENCE_ROLE_PRIORITY: Record<string, number> = {
  description: 0,
  main: 1,
  variation: 2,
};

export function computeAdaptiveGrid(count: number): {
  columns: number;
  tileSize: number;
} {
  if (count <= 4) return { columns: 2, tileSize: 768 };
  if (count <= 9) return { columns: 3, tileSize: 512 };
  if (count <= 16) return { columns: 4, tileSize: 420 };
  if (count <= 25) return { columns: 5, tileSize: 360 };
  return { columns: 6, tileSize: 300 };
}

export async function computeDHash64(imgBuffer: Buffer): Promise<bigint> {
  const { data } = await sharp(imgBuffer)
    .rotate()
    .greyscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let hash = 0n;
  for (let y = 0; y < 8; y += 1) {
    const rowOffset = y * 9;
    for (let x = 0; x < 8; x += 1) {
      hash <<= 1n;
      if ((data[rowOffset + x] ?? 0) > (data[rowOffset + x + 1] ?? 0)) {
        hash |= 1n;
      }
    }
  }
  return hash;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    x &= x - 1n;
    count += 1;
  }
  return count;
}

async function scoreSpecChartLikelihood(imgBuffer: Buffer): Promise<number> {
  try {
    const size = 128;
    const { data, info } = await sharp(imgBuffer)
      .rotate()
      .greyscale()
      .resize(size, size, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    const total = w * h;
    if (total === 0) return 0;

    let lightCount = 0;
    let edgeCount = 0;
    for (let y = 0; y < h; y += 1) {
      const row = y * w;
      for (let x = 0; x < w; x += 1) {
        const px = data[row + x] ?? 0;
        if (px > 225) lightCount += 1;
        if (x + 1 < w && Math.abs(px - (data[row + x + 1] ?? 0)) > 45) {
          edgeCount += 1;
        }
        if (y + 1 < h && Math.abs(px - (data[row + w + x] ?? 0)) > 45) {
          edgeCount += 1;
        }
      }
    }
    const lightRatio = lightCount / total;
    const edgeRatio = edgeCount / (total * 2);
    return (lightRatio >= 0.32 ? lightRatio : 0) * edgeRatio * 100;
  } catch {
    return 0;
  }
}

export function sortImagesForEvidenceSheet<
  T extends { id: string; role?: string | null; sort_index?: number | null },
>(images: T[], referenceImageId?: string | null, sizingImageIds?: string[]): T[] {
  const sizingSet = new Set(sizingImageIds ?? []);
  return [...images]
    .sort((a, b) => {
      const aIsRef = Boolean(referenceImageId) && a.id === referenceImageId;
      const bIsRef = Boolean(referenceImageId) && b.id === referenceImageId;
      if (aIsRef && !bIsRef) return -1;
      if (!aIsRef && bIsRef) return 1;

      const aIsSizing = sizingSet.has(a.id);
      const bIsSizing = sizingSet.has(b.id);
      if (aIsSizing && !bIsSizing) return -1;
      if (!aIsSizing && bIsSizing) return 1;

      const prioDiff =
        (EVIDENCE_ROLE_PRIORITY[a.role ?? ""] ?? 99) -
        (EVIDENCE_ROLE_PRIORITY[b.role ?? ""] ?? 99);
      if (prioDiff !== 0) return prioDiff;

      return (a.sort_index ?? 0) - (b.sort_index ?? 0);
    })
    .slice(0, 48);
}

/**
 * Computes a deterministic SHA-256 fingerprint over the sorted top-48 evidence
 * image descriptors plus pinned reference, sizing image IDs, and layout version.
 */
export function computeEvidenceFingerprint(
  images: EvidenceImageInput[],
  referenceImageId?: string | null,
  sizingImageIds?: string[]
): string {
  const refId = referenceImageId ?? null;
  const sizingIds = Array.isArray(sizingImageIds) ? sizingImageIds : [];
  const sorted = sortImagesForEvidenceSheet(images, refId, sizingIds);
  const payload = {
    layoutVersion: EVIDENCE_LAYOUT_VERSION,
    referenceImageId: refId,
    sizingImageIds: sizingIds,
    images: sorted.map((img) => ({
      id: img.id,
      role: img.role,
      sort_index: img.sort_index ?? 0,
      local_path: img.local_path ?? null,
      remote_url: img.remote_url ?? null,
      variation_name: img.variation_name ?? null,
    })),
  };
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

async function createPlaceholderTile(size: number): Promise<Buffer> {
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 3,
      background: "#d6cfc7",
    },
  })
    .png()
    .toBuffer();
}

function makeBadgeSvg(params: {
  posNum: number;
  isRef: boolean;
  isSizing: boolean;
  large: boolean;
  detail?: boolean;
}): Buffer {
  const { posNum, isRef, isSizing, large, detail } = params;
  const badgeText = isRef
    ? `#${posNum} REF`
    : isSizing
      ? `#${posNum} SIZE`
      : `#${posNum}`;
  const badgeColor = isRef ? "#F1641E" : isSizing ? "#0F766E" : "#18181B";
  const height = detail ? 28 : large ? 26 : 20;
  const fontSize = detail ? 14 : large ? 13 : 11;
  const textY = detail ? 19 : large ? 18 : 14;
  const width = detail
    ? isRef
      ? 74
      : isSizing
        ? 82
        : 44
    : large
      ? isRef
        ? 68
        : isSizing
          ? 74
          : 40
      : isRef
        ? 54
        : isSizing
          ? 58
          : 32;
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" rx="4" fill="${badgeColor}" />` +
      `<text x="${width / 2}" y="${textY}" font-family="monospace, sans-serif" font-size="${fontSize}" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${badgeText}</text>` +
      `</svg>`
  );
}

/**
 * Composites up to 48 product photos into a single adaptive-resolution JPEG contact
 * sheet with `#N REF` (orange), `#N SIZE` (teal), and `#N` (charcoal) index badges,
 * optional near-duplicate stripping, and an optional crisp 800px detail sheet.
 */
export async function prepareEvidenceSheet(
  options: PrepareEvidenceSheetOptions
): Promise<EvidenceSheetResult> {
  const refId = options.referenceImageId ?? null;
  const sizingIds = Array.isArray(options.sizingImageIds)
    ? options.sizingImageIds
    : [];
  const sizingSet = new Set(sizingIds);
  const sortedImages = sortImagesForEvidenceSheet(options.images, refId, sizingIds);

  // Step 1: Load image buffers in parallel.
  const loadedPool = await runPool(sortedImages, 8, async (item) => {
    let imgBuffer: Buffer | null = null;
    if (item.buffer) {
      imgBuffer = item.buffer;
    } else if (item.local_path && options.assetStore?.assetExists(item.local_path)) {
      try {
        imgBuffer = options.assetStore.readAsset(item.local_path);
      } catch {
        imgBuffer = null;
      }
    } else if (item.remote_url && options.allowRemoteFetch !== false) {
      try {
        const fetched = await downloadRemoteImage(item.remote_url);
        imgBuffer = fetched.buffer;
      } catch {
        imgBuffer = null;
      }
    }
    return { item, imgBuffer, isPlaceholder: !imgBuffer };
  });

  const loaded: Array<{
    item: EvidenceImageInput;
    imgBuffer: Buffer | null;
    isPlaceholder: boolean;
  }> = [];
  for (const settled of loadedPool) {
    if (settled.status === "rejected") throw settled.reason;
    loaded.push(settled.value);
  }

  // Step 2: Optional local dHash near-duplicate filtering for large galleries (>12).
  let kept = loaded;
  let dedupedCount = 0;
  if (options.dedupeNearIdentical === true && loaded.length > 12) {
    const hashPool = await runPool(loaded, 8, async (entry) => {
      if (!entry.imgBuffer) return null;
      try {
        return await computeDHash64(entry.imgBuffer);
      } catch {
        return null;
      }
    });
    const keptItems: typeof loaded = [];
    const keptHashes: bigint[] = [];
    const keptVariations = new Set<string>();

    for (let i = 0; i < loaded.length; i += 1) {
      const entry = loaded[i]!;
      const settledHash = hashPool[i];
      const hash = settledHash?.status === "fulfilled" ? settledHash.value : null;
      const isRef = Boolean(refId) && entry.item.id === refId;
      const isSizing = sizingSet.has(entry.item.id);
      const variationKey = entry.item.variation_name?.trim().toLowerCase() || "";
      const isNewVariation = Boolean(variationKey) && !keptVariations.has(variationKey);

      const shouldKeepAlways = isRef || isSizing || isNewVariation || hash === null;
      if (shouldKeepAlways) {
        keptItems.push(entry);
        if (hash !== null) keptHashes.push(hash);
        if (variationKey) keptVariations.add(variationKey);
        continue;
      }

      const isNearDup = keptHashes.some((prev) => hammingDistance64(hash, prev) <= 2);
      if (isNearDup) {
        dedupedCount += 1;
      } else {
        keptItems.push(entry);
        keptHashes.push(hash);
        if (variationKey) keptVariations.add(variationKey);
      }
    }
    kept = keptItems;
  }

  // Step 3: Adaptive grid sizing so small/medium galleries stay ultra-sharp.
  const { columns, tileSize } = computeAdaptiveGrid(kept.length);
  const rows = Math.max(1, Math.ceil(kept.length / columns));
  const largeBadge = tileSize >= 500;
  const innerSize = tileSize - 12;

  const tileResults = await runPool(kept, 8, async (entry, position) => {
    const item = entry.item;
    const rawBuffer = entry.imgBuffer ?? (await createPlaceholderTile(innerSize));
    const tileLeft = (position % columns) * tileSize + 6;
    const tileTop = Math.floor(position / columns) * tileSize + 6;

    let tileBuffer: Buffer;
    try {
      tileBuffer = await sharp(rawBuffer)
        .rotate()
        .resize(innerSize, innerSize, {
          fit: "contain",
          background: "#f7f4ed",
        })
        .flatten({ background: "#f7f4ed" })
        .jpeg({ quality: 86, chromaSubsampling: "4:4:4" })
        .toBuffer();
    } catch {
      const placeholder = await createPlaceholderTile(innerSize);
      tileBuffer = await sharp(placeholder)
        .jpeg({ quality: 86, chromaSubsampling: "4:4:4" })
        .toBuffer();
    }

    const posNum = position + 1;
    const isRef = item.id === refId;
    const isSizing = sizingSet.has(item.id);
    const badgeSvg = makeBadgeSvg({
      posNum,
      isRef,
      isSizing,
      large: largeBadge,
    });

    let hiResTile: { position: number; id: string; buffer: Buffer } | null = null;
    if (options.includeTileBuffers) {
      try {
        const hiRes = await sharp(rawBuffer)
          .rotate()
          .resize(1400, 1400, {
            fit: "inside",
            withoutEnlargement: true,
          })
          .flatten({ background: "#f7f4ed" })
          .jpeg({ quality: 86 })
          .toBuffer();
        hiResTile = { position: posNum, id: item.id, buffer: hiRes };
      } catch {
        // Skip unreadable hi-res tile.
      }
    }

    const manifestEntry: EvidenceManifestImageEntry = {
      position: posNum,
      id: item.id,
      role: item.role,
      variation_name: item.variation_name ?? null,
      reference: isRef,
      sizing: isSizing,
      local_path: item.local_path ?? null,
      remote_url: item.remote_url ?? null,
    };

    return {
      tileComposite: { input: tileBuffer, left: tileLeft, top: tileTop } as OverlayOptions,
      badgeComposite: { input: badgeSvg, left: tileLeft + 4, top: tileTop + 4 } as OverlayOptions,
      manifestEntry,
      hiResTile,
    };
  });

  const composites: OverlayOptions[] = [];
  const manifestEntries: EvidenceManifestImageEntry[] = [];
  const tileBuffers: Array<{ position: number; id: string; buffer: Buffer }> = [];

  for (let position = 0; position < tileResults.length; position += 1) {
    const settled = tileResults[position];
    if (settled.status === "rejected") {
      throw settled.reason;
    }
    composites.push(settled.value.tileComposite, settled.value.badgeComposite);
    manifestEntries.push(settled.value.manifestEntry);
    if (settled.value.hiResTile) {
      tileBuffers.push(settled.value.hiResTile);
    }
  }

  const canvasWidth = columns * tileSize;
  const canvasHeight = rows * tileSize;

  const contactSheetBuffer = await sharp({
    create: {
      width: canvasWidth,
      height: canvasHeight,
      channels: 3,
      background: "#e8e1d6",
    },
  })
    .composite(composites)
    .jpeg({ quality: 86, chromaSubsampling: "4:4:4" })
    .toBuffer();

  // Step 4: Optional auto-packed 800px detail sheet (sizing + spec-chart candidates + hero).
  let detailSheetBuffer: Buffer | undefined;
  let detailSheetTilePositions: number[] | undefined;

  if (options.includeDetailSheet === true && (kept.length > 4 || sizingSet.size > 0)) {
    const pickedPositions: number[] = [];
    const pickedSet = new Set<number>();

    // 1. All pinned sizing tiles (up to 3)
    for (const entry of manifestEntries) {
      if (entry.sizing && pickedPositions.length < 3 && !pickedSet.has(entry.position)) {
        pickedPositions.push(entry.position);
        pickedSet.add(entry.position);
      }
    }

    // 2. Auto-detect likely spec/dimension charts to fill up to 3 slots
    if (pickedPositions.length < 3) {
      const scorePool = await runPool(kept, 8, async (entry, idx) => {
        const pos = idx + 1;
        if (pickedSet.has(pos) || !entry.imgBuffer) return { pos, score: 0 };
        const score = await scoreSpecChartLikelihood(entry.imgBuffer);
        return { pos, score };
      });
      const candidates: Array<{ pos: number; score: number }> = [];
      for (const s of scorePool) {
        if (s.status === "fulfilled" && s.value.score >= 4.5) {
          candidates.push(s.value);
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      for (const c of candidates) {
        if (pickedPositions.length >= 3) break;
        if (!pickedSet.has(c.pos)) {
          pickedPositions.push(c.pos);
          pickedSet.add(c.pos);
        }
      }
    }

    // 3. Always include #1 hero tile if space remains (max 4)
    if (kept.length > 0 && !pickedSet.has(1) && pickedPositions.length < 4) {
      pickedPositions.unshift(1);
      pickedSet.add(1);
    }

    if (pickedPositions.length > 0) {
      const detailTileSize = 800;
      const detailInner = detailTileSize - 12;
      const dCols = pickedPositions.length === 1 ? 1 : 2;
      const dRows = Math.ceil(pickedPositions.length / dCols);

      const detailResults = await runPool(pickedPositions, 4, async (posNum, idx) => {
        const entry = kept[posNum - 1]!;
        const manifest = manifestEntries[posNum - 1]!;
        const rawBuf = entry.imgBuffer ?? (await createPlaceholderTile(detailInner));
        const left = (idx % dCols) * detailTileSize + 6;
        const top = Math.floor(idx / dCols) * detailTileSize + 6;

        let buf: Buffer;
        try {
          buf = await sharp(rawBuf)
            .rotate()
            .resize(detailInner, detailInner, {
              fit: "contain",
              background: "#f7f4ed",
            })
            .flatten({ background: "#f7f4ed" })
            .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
            .toBuffer();
        } catch {
          const placeholder = await createPlaceholderTile(detailInner);
          buf = await sharp(placeholder)
            .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
            .toBuffer();
        }

        const badge = makeBadgeSvg({
          posNum,
          isRef: manifest.reference,
          isSizing: manifest.sizing,
          large: true,
          detail: true,
        });

        return {
          tile: { input: buf, left, top } as OverlayOptions,
          badge: { input: badge, left: left + 6, top: top + 6 } as OverlayOptions,
        };
      });

      const dComposites: OverlayOptions[] = [];
      for (const s of detailResults) {
        if (s.status === "rejected") throw s.reason;
        dComposites.push(s.value.tile, s.value.badge);
      }

      detailSheetBuffer = await sharp({
        create: {
          width: dCols * detailTileSize,
          height: dRows * detailTileSize,
          channels: 3,
          background: "#e8e1d6",
        },
      })
        .composite(dComposites)
        .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
        .toBuffer();
      detailSheetTilePositions = pickedPositions;
    }
  }

  return {
    contactSheetBuffer,
    mimeType: "image/jpeg",
    width: canvasWidth,
    height: canvasHeight,
    tileSize,
    columns,
    ...(options.dedupeNearIdentical ? { dedupedCount } : {}),
    ...(detailSheetBuffer
      ? { detailSheetBuffer, detailSheetTilePositions }
      : {}),
    manifest: {
      schema_version: EVIDENCE_LAYOUT_VERSION,
      product_id: options.productId,
      reference_image_id: refId,
      total_images: kept.length,
      images: manifestEntries,
    },
    ...(options.includeTileBuffers ? { tileBuffers } : {}),
  };
}
