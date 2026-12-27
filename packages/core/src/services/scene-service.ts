import fs from "node:fs";
import path from "node:path";
import type { StudioDb } from "../db/client.js";
import { withTransaction } from "../db/client.js";
import {
  newId,
  nowIso,
  safeJsonParse,
  type ProductRow,
  type ScenePromptPackRow,
  type SceneVariantRow,
} from "../db/schema.js";
import {
  assetPublicUrl,
  createAssetStore,
  type AssetStore,
} from "../asset-store.js";
import { ALT_TEXT_MAX } from "../domain/alt-text.js";
import {
  orderGalleryPhotos,
  planMissingGalleryPositions,
} from "../domain/photo-order.js";
import { NotFoundError, ValidationError } from "../errors.js";
import {
  assertZeroMetadataAndC2PA,
  cleanUploadedPhoto,
  type ScrubAudit,
} from "../image-metadata-scrubber.js";
import { MAX_UPLOAD_BYTES, OVERSIZE_UPLOAD_MESSAGE } from "../single-file-upload.js";

export interface SceneVariant {
  id: string;
  product_id: string;
  preset_key: string | null;
  provider: string;
  prompt: string;
  local_path: string;
  url: string;
  approved: boolean;
  position: number | null;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  forensics: ScrubAudit | null;
  created_at: string;
}

export interface ScenePromptPack {
  id: string;
  product_id: string;
  mode: string;
  flow_reference_image_id: string | null;
  prompts: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SaveSceneVariantInput {
  productId: string;
  buffer: Buffer | Uint8Array;
  presetKey?: string | null;
  provider?: string;
  prompt?: string;
  approved?: boolean;
  position?: number | null;
  altText?: string | null;
  dataDir?: string | null;
  assetStore?: AssetStore;
}

export interface ImportSceneFromFilePathInput {
  productId: string;
  filePath: string;
  presetKey?: string | null;
  provider?: string;
  prompt?: string;
  approved?: boolean;
  position?: number | null;
  altText?: string | null;
  dataDir?: string | null;
  assetStore?: AssetStore;
}

export interface UpdateSceneVariantInput {
  preset_key?: string | null;
  prompt?: string;
  approved?: boolean;
  position?: number | null;
  alt_text?: string | null;
}

export interface SavePromptPackInput {
  productId: string;
  mode?: string;
  flowReferenceImageId?: string | null;
  prompts: Record<string, unknown> | unknown[];
}

function getStore(options: { dataDir?: string | null; assetStore?: AssetStore }): AssetStore {
  return options.assetStore ?? createAssetStore(options.dataDir);
}

function requireProductRow(db: StudioDb, productId: string): ProductRow {
  const row = db
    .prepare("SELECT * FROM products WHERE id = ?")
    .get(productId) as unknown as ProductRow | undefined;
  if (!row) throw new NotFoundError("Product");
  return row;
}

function mapSceneVariantRow(row: SceneVariantRow): SceneVariant {
  return {
    id: row.id,
    product_id: row.product_id,
    preset_key: row.preset_key,
    provider: row.provider,
    prompt: row.prompt,
    local_path: row.local_path,
    url: assetPublicUrl(row.local_path),
    approved: Boolean(row.approved),
    position: row.position,
    alt_text: row.alt_text,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    forensics: row.forensics_json
      ? safeJsonParse<ScrubAudit | null>(row.forensics_json, null)
      : null,
    created_at: row.created_at,
  };
}

function mapPromptPackRow(row: ScenePromptPackRow): ScenePromptPack {
  const parsed = safeJsonParse<Record<string, unknown>>(row.prompts_json, {});
  return {
    id: row.id,
    product_id: row.product_id,
    mode: row.mode,
    flow_reference_image_id: row.flow_reference_image_id,
    prompts: Array.isArray(parsed) ? { prompts: parsed } : parsed,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function normalizeAltTextInput(
  raw: string | null | undefined
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length > ALT_TEXT_MAX) {
    throw new ValidationError(`Alt text must be at most ${ALT_TEXT_MAX} characters`);
  }
  return trimmed;
}

function assignMissingPositionsInTx(db: StudioDb, productId: string): void {
  const rows = db
    .prepare(
      "SELECT id, approved, position, created_at FROM scene_variants WHERE product_id = ?"
    )
    .all(productId) as unknown as Array<{
    id: string;
    approved: number;
    position: number | null;
    created_at: string;
  }>;
  const plan = planMissingGalleryPositions(rows);
  if (plan.length === 0) return;
  const stmt = db.prepare("UPDATE scene_variants SET position = ? WHERE id = ?");
  for (const item of plan) {
    stmt.run(item.position, item.id);
  }
}

export function listSceneVariants(
  db: StudioDb,
  productId: string
): SceneVariant[] {
  const rows = db
    .prepare(
      `SELECT * FROM scene_variants
       WHERE product_id = ?
       ORDER BY (CASE WHEN position IS NULL THEN 1 ELSE 0 END), position ASC, created_at ASC, id ASC`
    )
    .all(productId) as unknown as SceneVariantRow[];
  return rows.map(mapSceneVariantRow);
}

export function getSceneVariant(
  db: StudioDb,
  variantId: string
): SceneVariant | null {
  const row = db
    .prepare("SELECT * FROM scene_variants WHERE id = ?")
    .get(variantId) as unknown as SceneVariantRow | undefined;
  return row ? mapSceneVariantRow(row) : null;
}

export function listGalleryPhotos(
  db: StudioDb,
  productId: string
): SceneVariant[] {
  return orderGalleryPhotos(listSceneVariants(db, productId));
}

export async function saveSceneVariant(
  db: StudioDb,
  input: SaveSceneVariantInput
): Promise<SceneVariant> {
  const product = requireProductRow(db, input.productId);
  const store = getStore(input);
  const altText = normalizeAltTextInput(input.altText) ?? null;

  const cleaned = await cleanUploadedPhoto(input.buffer);
  await assertZeroMetadataAndC2PA(cleaned.buffer);

  const variantId = newId("scene");
  const relPath = `shops/${product.shop_id}/products/${product.id}/scenes/${variantId}.${cleaned.ext}`;
  const storedPath = store.writeAsset(relPath, cleaned.buffer);

  const now = nowIso();
  const approved = input.approved ?? true;
  const explicitPosition =
    typeof input.position === "number" && Number.isFinite(input.position)
      ? Math.max(1, Math.floor(input.position))
      : null;

  try {
    return withTransaction(db, () => {
      db.prepare(
        `INSERT INTO scene_variants (
          id, product_id, preset_key, provider, prompt, local_path,
          approved, position, alt_text, width, height, bytes,
          forensics_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        variantId,
        product.id,
        input.presetKey?.trim() || null,
        input.provider?.trim() || "agent",
        input.prompt?.trim() ?? "",
        storedPath,
        approved ? 1 : 0,
        explicitPosition,
        altText,
        cleaned.audit.width,
        cleaned.audit.height,
        cleaned.buffer.length,
        JSON.stringify(cleaned.audit),
        now
      );

      if (approved && explicitPosition === null) {
        assignMissingPositionsInTx(db, product.id);
      }

      db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
        now,
        product.id
      );

      return getSceneVariant(db, variantId)!;
    });
  } catch (err) {
    store.deleteAsset(storedPath);
    throw err;
  }
}

export async function importSceneFromFilePath(
  db: StudioDb,
  input: ImportSceneFromFilePathInput
): Promise<SceneVariant> {
  if (!input.filePath?.trim()) {
    throw new ValidationError("filePath is required");
  }
  const resolved = path.resolve(input.filePath.trim());
  if (!fs.existsSync(resolved)) {
    throw new ValidationError(`Image file not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new ValidationError(`Path is not a regular file: ${resolved}`);
  }
  if (stat.size > MAX_UPLOAD_BYTES) {
    throw new ValidationError(OVERSIZE_UPLOAD_MESSAGE);
  }
  const buffer = fs.readFileSync(resolved);
  return saveSceneVariant(db, {
    productId: input.productId,
    buffer,
    presetKey: input.presetKey,
    provider: input.provider ?? "agent-native",
    prompt: input.prompt,
    approved: input.approved ?? true,
    position: input.position,
    altText: input.altText,
    dataDir: input.dataDir,
    assetStore: input.assetStore,
  });
}

export function updateSceneVariant(
  db: StudioDb,
  variantId: string,
  patch: UpdateSceneVariantInput
): SceneVariant {
  return withTransaction(db, () => {
    const row = db
      .prepare("SELECT * FROM scene_variants WHERE id = ?")
      .get(variantId) as unknown as SceneVariantRow | undefined;
    if (!row) throw new NotFoundError("Scene variant");

    const nextApproved =
      patch.approved !== undefined ? patch.approved : Boolean(row.approved);
    const nextPosition =
      patch.position !== undefined
        ? patch.position === null
          ? null
          : Math.max(1, Math.floor(patch.position))
        : row.position;
    const nextAltText =
      patch.alt_text !== undefined
        ? normalizeAltTextInput(patch.alt_text) ?? null
        : row.alt_text;
    const nextPresetKey =
      patch.preset_key !== undefined
        ? patch.preset_key?.trim() || null
        : row.preset_key;
    const nextPrompt =
      patch.prompt !== undefined ? patch.prompt.trim() : row.prompt;

    db.prepare(
      `UPDATE scene_variants SET
        preset_key = ?,
        prompt = ?,
        approved = ?,
        position = ?,
        alt_text = ?
      WHERE id = ?`
    ).run(
      nextPresetKey,
      nextPrompt,
      nextApproved ? 1 : 0,
      nextPosition,
      nextAltText,
      variantId
    );

    if (nextApproved && nextPosition === null) {
      assignMissingPositionsInTx(db, row.product_id);
    }

    db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
      nowIso(),
      row.product_id
    );

    return getSceneVariant(db, variantId)!;
  });
}

export function reorderScenes(
  db: StudioDb,
  productId: string,
  orderedVariantIds: readonly string[]
): SceneVariant[] {
  requireProductRow(db, productId);
  return withTransaction(db, () => {
    const existing = listSceneVariants(db, productId);
    const existingIds = new Set(existing.map((v) => v.id));

    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const id of orderedVariantIds) {
      if (existingIds.has(id) && !seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
    for (const v of existing) {
      if (!seen.has(v.id)) {
        ordered.push(v.id);
      }
    }

    const stmt = db.prepare(
      "UPDATE scene_variants SET position = ? WHERE id = ? AND product_id = ?"
    );
    ordered.forEach((id, index) => {
      stmt.run(index + 1, id, productId);
    });

    db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
      nowIso(),
      productId
    );

    return listSceneVariants(db, productId);
  });
}

export function deleteSceneVariant(
  db: StudioDb,
  variantId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): { deleted: boolean } {
  const existing = getSceneVariant(db, variantId);
  if (!existing) return { deleted: false };

  db.prepare("DELETE FROM scene_variants WHERE id = ?").run(variantId);
  db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
    nowIso(),
    existing.product_id
  );

  const store = getStore(options);
  store.deleteAsset(existing.local_path);
  return { deleted: true };
}

export function getPromptPack(
  db: StudioDb,
  productId: string
): ScenePromptPack | null {
  const row = db
    .prepare("SELECT * FROM scene_prompt_packs WHERE product_id = ?")
    .get(productId) as unknown as ScenePromptPackRow | undefined;
  return row ? mapPromptPackRow(row) : null;
}

export function savePromptPack(
  db: StudioDb,
  input: SavePromptPackInput
): ScenePromptPack {
  requireProductRow(db, input.productId);
  const now = nowIso();
  const mode = input.mode?.trim() || "manual_i2i";
  const payload = Array.isArray(input.prompts)
    ? { prompts: input.prompts }
    : input.prompts;
  const serialized = JSON.stringify(payload);
  const existing = getPromptPack(db, input.productId);

  if (existing) {
    db.prepare(
      `UPDATE scene_prompt_packs SET
        mode = ?,
        flow_reference_image_id = ?,
        prompts_json = ?,
        updated_at = ?
      WHERE product_id = ?`
    ).run(
      mode,
      input.flowReferenceImageId ?? existing.flow_reference_image_id,
      serialized,
      now,
      input.productId
    );
  } else {
    db.prepare(
      `INSERT INTO scene_prompt_packs (
        id, product_id, mode, flow_reference_image_id, prompts_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newId("pack"),
      input.productId,
      mode,
      input.flowReferenceImageId ?? null,
      serialized,
      now,
      now
    );
  }

  db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
    now,
    input.productId
  );

  return getPromptPack(db, input.productId)!;
}
