import sharp, { type OverlayOptions } from "sharp";
import type { ImageRole } from "./domain/etsy-rules.js";
import type { AssetStore } from "./asset-store.js";
import { downloadRemoteImage } from "./image-fetch.js";

sharp.cache(false);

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

/**
 * Composites up to 48 product photos into a single 6-column JPEG contact sheet
 * with `#N REF` (orange), `#N SIZE` (teal), and `#N` (charcoal) index badges.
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

  const tileSize = 220;
  const columns = 6;
  const count = sortedImages.length;
  const rows = Math.max(1, Math.ceil(count / columns));
  const composites: OverlayOptions[] = [];
  const manifestEntries: EvidenceManifestImageEntry[] = [];
  const tileBuffers: Array<{ position: number; id: string; buffer: Buffer }> = [];

  for (let position = 0; position < count; position += 1) {
    const item = sortedImages[position];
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

    if (!imgBuffer) {
      imgBuffer = await createPlaceholderTile(tileSize - 12);
    }

    const tileLeft = (position % columns) * tileSize + 6;
    const tileTop = Math.floor(position / columns) * tileSize + 6;

    let tileBuffer: Buffer;
    try {
      tileBuffer = await sharp(imgBuffer)
        .rotate()
        .resize(tileSize - 12, tileSize - 12, {
          fit: "contain",
          background: "#f7f4ed",
        })
        .flatten({ background: "#f7f4ed" })
        .jpeg({ quality: 78 })
        .toBuffer();
    } catch {
      const placeholder = await createPlaceholderTile(tileSize - 12);
      tileBuffer = await sharp(placeholder).jpeg({ quality: 78 }).toBuffer();
    }

    composites.push({
      input: tileBuffer,
      left: tileLeft,
      top: tileTop,
    });

    const posNum = position + 1;
    const isRef = item.id === refId;
    const isSizing = sizingSet.has(item.id);
    const badgeText = isRef
      ? `#${posNum} REF`
      : isSizing
        ? `#${posNum} SIZE`
        : `#${posNum}`;
    const badgeWidth = isRef ? 54 : isSizing ? 58 : 32;
    const badgeColor = isRef ? "#F1641E" : isSizing ? "#0F766E" : "#18181B";
    const badgeSvg = Buffer.from(
      `<svg width="${badgeWidth}" height="20" xmlns="http://www.w3.org/2000/svg">` +
        `<rect width="${badgeWidth}" height="20" rx="4" fill="${badgeColor}" />` +
        `<text x="${badgeWidth / 2}" y="14" font-family="monospace, sans-serif" font-size="11" font-weight="bold" fill="#FFFFFF" text-anchor="middle">${badgeText}</text>` +
        `</svg>`
    );

    composites.push({
      input: badgeSvg,
      left: tileLeft + 4,
      top: tileTop + 4,
    });

    if (options.includeTileBuffers) {
      try {
        const hiRes = await sharp(imgBuffer)
          .rotate()
          .resize(1400, 1400, {
            fit: "inside",
            withoutEnlargement: true,
          })
          .flatten({ background: "#f7f4ed" })
          .jpeg({ quality: 86 })
          .toBuffer();
        tileBuffers.push({ position: posNum, id: item.id, buffer: hiRes });
      } catch {
        // Skip unreadable hi-res tile.
      }
    }

    manifestEntries.push({
      position: posNum,
      id: item.id,
      role: item.role,
      variation_name: item.variation_name ?? null,
      reference: isRef,
      sizing: isSizing,
      local_path: item.local_path ?? null,
      remote_url: item.remote_url ?? null,
    });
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
    .jpeg({ quality: 82 })
    .toBuffer();

  return {
    contactSheetBuffer,
    mimeType: "image/jpeg",
    width: canvasWidth,
    height: canvasHeight,
    manifest: {
      schema_version: 1,
      product_id: options.productId,
      reference_image_id: refId,
      total_images: count,
      images: manifestEntries,
    },
    ...(options.includeTileBuffers ? { tileBuffers } : {}),
  };
}
