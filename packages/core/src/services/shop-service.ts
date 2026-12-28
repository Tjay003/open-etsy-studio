import type { StudioDb } from "../db/client.js";
import { newId, nowIso, safeJsonParse, type ShopRow } from "../db/schema.js";
import {
  assetPublicUrl,
  createAssetStore,
  type AssetStore,
} from "../asset-store.js";
import {
  APPS_SCRIPT_WEBHOOK_HINT,
  isAppsScriptWebhookUrl,
} from "../export/apps-script-webhook.js";
import {
  normalizePricingRounding,
  type PricingRounding,
} from "../domain/pricing.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { cleanUploadedPhoto } from "../image-metadata-scrubber.js";
import {
  cloneSceneSlots,
  DEFAULT_SCENE_SLOTS,
  SceneSlotsSchema,
  type SceneSlotConfig,
} from "../scene-blueprint.js";
import { getActiveShopId, setActiveShopId } from "./settings-service.js";

export interface Shop {
  id: string;
  shop_name: string;
  tagline: string;
  niche: string;
  voice: string;
  brand_profile: string;
  seo_rules: string;
  formatting_rules: string;
  description_structure: string;
  banned_language: string;
  policy_footer: string;
  require_policy_footer: boolean;
  google_sheets_webhook_url: string;
  scene_design_theme: string;
  scene_slots: SceneSlotConfig[];
  pricing_markup_multiplier: number | null;
  pricing_rounding: PricingRounding;
  next_item_number: number;
  created_at: string;
  updated_at: string;
}

export interface CreateShopInput {
  id?: string;
  shop_name: string;
  tagline?: string;
  niche?: string;
  voice?: string;
  brand_profile?: string;
  seo_rules?: string;
  formatting_rules?: string;
  description_structure?: string;
  banned_language?: string;
  policy_footer?: string;
  require_policy_footer?: boolean;
  google_sheets_webhook_url?: string;
  scene_design_theme?: string;
  scene_slots?: SceneSlotConfig[];
  pricing_markup_multiplier?: number | null;
  pricing_rounding?: PricingRounding | string | null;
  next_item_number?: number;
  setActive?: boolean;
}

export interface UpdateShopInput {
  shop_name?: string;
  tagline?: string;
  niche?: string;
  voice?: string;
  brand_profile?: string;
  seo_rules?: string;
  formatting_rules?: string;
  description_structure?: string;
  banned_language?: string;
  policy_footer?: string;
  require_policy_footer?: boolean;
  google_sheets_webhook_url?: string;
  scene_design_theme?: string;
  scene_slots?: SceneSlotConfig[];
  pricing_markup_multiplier?: number | null;
  pricing_rounding?: PricingRounding | string | null;
  next_item_number?: number;
}

export interface ResolvedShopPricing {
  markupMultiplier: number | null;
  rounding: PricingRounding;
}

function parseSlots(raw: string): SceneSlotConfig[] {
  const parsed = safeJsonParse<unknown>(raw, null);
  const result = SceneSlotsSchema.safeParse(parsed);
  if (result.success && result.data.length > 0) {
    return result.data;
  }
  return cloneSceneSlots(DEFAULT_SCENE_SLOTS);
}

function mapShopRow(row: ShopRow): Shop {
  return {
    id: row.id,
    shop_name: row.shop_name,
    tagline: row.tagline ?? "",
    niche: row.niche,
    voice: row.voice,
    brand_profile: row.brand_profile,
    seo_rules: row.seo_rules,
    formatting_rules: row.formatting_rules,
    description_structure: row.description_structure,
    banned_language: row.banned_language,
    policy_footer: row.policy_footer,
    require_policy_footer: Boolean(row.require_policy_footer),
    google_sheets_webhook_url: row.google_sheets_webhook_url ?? "",
    scene_design_theme: row.scene_design_theme,
    scene_slots: parseSlots(row.scene_slots_json),
    pricing_markup_multiplier:
      typeof row.pricing_markup_multiplier === "number" &&
      Number.isFinite(row.pricing_markup_multiplier) &&
      row.pricing_markup_multiplier > 0
        ? row.pricing_markup_multiplier
        : null,
    pricing_rounding: normalizePricingRounding(row.pricing_rounding),
    next_item_number:
      typeof row.next_item_number === "number" &&
      Number.isInteger(row.next_item_number) &&
      row.next_item_number >= 1
        ? row.next_item_number
        : 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function normalizeWebhookUrl(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (!isAppsScriptWebhookUrl(trimmed)) {
    throw new ValidationError(
      `Invalid Google Sheets webhook URL. ${APPS_SCRIPT_WEBHOOK_HINT}`
    );
  }
  return trimmed;
}

function normalizeNextItemNumber(raw: number | undefined, fallback = 1): number {
  if (raw === undefined) return fallback;
  if (!Number.isInteger(raw) || raw < 1) {
    throw new ValidationError("Next item number must be an integer >= 1");
  }
  return raw;
}

function normalizeMarkup(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (!Number.isFinite(raw) || raw <= 0) {
    throw new ValidationError("Pricing markup multiplier must be a positive number");
  }
  return Number(raw.toFixed(4));
}

function validateSlots(slots: SceneSlotConfig[] | undefined): SceneSlotConfig[] {
  if (!slots) return cloneSceneSlots(DEFAULT_SCENE_SLOTS);
  const parsed = SceneSlotsSchema.safeParse(slots);
  if (!parsed.success) {
    throw new ValidationError(`Invalid scene slots: ${parsed.error.message}`);
  }
  return parsed.data;
}

export function listShops(db: StudioDb): Shop[] {
  const rows = db
    .prepare("SELECT * FROM shops ORDER BY created_at ASC, shop_name ASC")
    .all() as unknown as ShopRow[];
  return rows.map(mapShopRow);
}

export function getShop(db: StudioDb, shopId: string): Shop | null {
  const row = db
    .prepare("SELECT * FROM shops WHERE id = ?")
    .get(shopId) as unknown as ShopRow | undefined;
  return row ? mapShopRow(row) : null;
}

export function requireShop(db: StudioDb, shopId: string): Shop {
  const shop = getShop(db, shopId);
  if (!shop) throw new NotFoundError("Shop");
  return shop;
}

export function createShop(db: StudioDb, input: CreateShopInput): Shop {
  const name = input.shop_name?.trim();
  if (!name) throw new ValidationError("shop_name is required");

  const id = input.id?.trim() || newId("shop");
  const now = nowIso();
  const slots = validateSlots(input.scene_slots);
  const markup = normalizeMarkup(input.pricing_markup_multiplier);
  const rounding = normalizePricingRounding(input.pricing_rounding);
  const webhookUrl = normalizeWebhookUrl(input.google_sheets_webhook_url);
  const nextItemNumber = normalizeNextItemNumber(input.next_item_number, 1);

  db.prepare(
    `INSERT INTO shops (
      id, shop_name, tagline, niche, voice, brand_profile, seo_rules,
      formatting_rules, description_structure, banned_language,
      policy_footer, require_policy_footer, google_sheets_webhook_url,
      scene_design_theme, scene_slots_json,
      pricing_markup_multiplier, pricing_rounding, next_item_number,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    input.tagline?.trim() ?? "",
    input.niche?.trim() ?? "",
    input.voice?.trim() ?? "",
    input.brand_profile?.trim() ?? "",
    input.seo_rules?.trim() ?? "",
    input.formatting_rules?.trim() ?? "",
    input.description_structure?.trim() ?? "",
    input.banned_language?.trim() ?? "",
    input.policy_footer?.trim() ?? "",
    input.require_policy_footer ? 1 : 0,
    webhookUrl,
    input.scene_design_theme?.trim() ?? "",
    JSON.stringify(slots),
    markup,
    rounding,
    nextItemNumber,
    now,
    now
  );

  if (input.setActive || !getActiveShopId(db)) {
    setActiveShopId(db, id);
  }

  return requireShop(db, id);
}

export function updateShop(
  db: StudioDb,
  shopId: string,
  patch: UpdateShopInput
): Shop {
  const current = requireShop(db, shopId);
  const nextName =
    patch.shop_name !== undefined ? patch.shop_name.trim() : current.shop_name;
  if (!nextName) throw new ValidationError("shop_name cannot be empty");

  const nextSlots =
    patch.scene_slots !== undefined
      ? validateSlots(patch.scene_slots)
      : current.scene_slots;
  const nextMarkup =
    patch.pricing_markup_multiplier !== undefined
      ? normalizeMarkup(patch.pricing_markup_multiplier)
      : current.pricing_markup_multiplier;
  const nextRounding =
    patch.pricing_rounding !== undefined
      ? normalizePricingRounding(patch.pricing_rounding)
      : current.pricing_rounding;
  const nextWebhookUrl =
    patch.google_sheets_webhook_url !== undefined
      ? normalizeWebhookUrl(patch.google_sheets_webhook_url)
      : current.google_sheets_webhook_url;
  const nextItemNumber = normalizeNextItemNumber(
    patch.next_item_number,
    current.next_item_number
  );

  db.prepare(
    `UPDATE shops SET
      shop_name = ?,
      tagline = ?,
      niche = ?,
      voice = ?,
      brand_profile = ?,
      seo_rules = ?,
      formatting_rules = ?,
      description_structure = ?,
      banned_language = ?,
      policy_footer = ?,
      require_policy_footer = ?,
      google_sheets_webhook_url = ?,
      scene_design_theme = ?,
      scene_slots_json = ?,
      pricing_markup_multiplier = ?,
      pricing_rounding = ?,
      next_item_number = ?,
      updated_at = ?
    WHERE id = ?`
  ).run(
    nextName,
    patch.tagline !== undefined ? patch.tagline.trim() : current.tagline,
    patch.niche !== undefined ? patch.niche.trim() : current.niche,
    patch.voice !== undefined ? patch.voice.trim() : current.voice,
    patch.brand_profile !== undefined
      ? patch.brand_profile.trim()
      : current.brand_profile,
    patch.seo_rules !== undefined ? patch.seo_rules.trim() : current.seo_rules,
    patch.formatting_rules !== undefined
      ? patch.formatting_rules.trim()
      : current.formatting_rules,
    patch.description_structure !== undefined
      ? patch.description_structure.trim()
      : current.description_structure,
    patch.banned_language !== undefined
      ? patch.banned_language.trim()
      : current.banned_language,
    patch.policy_footer !== undefined
      ? patch.policy_footer.trim()
      : current.policy_footer,
    patch.require_policy_footer !== undefined
      ? patch.require_policy_footer
        ? 1
        : 0
      : current.require_policy_footer
        ? 1
        : 0,
    nextWebhookUrl,
    patch.scene_design_theme !== undefined
      ? patch.scene_design_theme.trim()
      : current.scene_design_theme,
    JSON.stringify(nextSlots),
    nextMarkup,
    nextRounding,
    nextItemNumber,
    nowIso(),
    shopId
  );

  return requireShop(db, shopId);
}

export function deleteShop(
  db: StudioDb,
  shopId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): { deleted: boolean } {
  const existing = getShop(db, shopId);
  if (!existing) return { deleted: false };

  db.prepare("DELETE FROM shops WHERE id = ?").run(shopId);

  if (getActiveShopId(db) === shopId) {
    const remaining = listShops(db);
    setActiveShopId(db, remaining[0]?.id ?? null);
  }

  const store =
    options.assetStore ??
    (options.dataDir ? createAssetStore(options.dataDir) : null);
  if (store) {
    store.deletePrefix(`shops/${shopId}`);
  }

  return { deleted: true };
}

export function copyShopSceneSlots(
  db: StudioDb,
  sourceShopId: string,
  targetShopId: string
): Shop {
  const source = requireShop(db, sourceShopId);
  requireShop(db, targetShopId);
  return updateShop(db, targetShopId, {
    scene_design_theme: source.scene_design_theme,
    scene_slots: cloneSceneSlots(source.scene_slots),
  });
}

export function resolveShopPricing(
  shop: Pick<Shop, "pricing_markup_multiplier" | "pricing_rounding"> | null | undefined
): ResolvedShopPricing {
  if (!shop) {
    return { markupMultiplier: null, rounding: "none" };
  }
  return {
    markupMultiplier:
      typeof shop.pricing_markup_multiplier === "number" &&
      Number.isFinite(shop.pricing_markup_multiplier) &&
      shop.pricing_markup_multiplier > 0
        ? shop.pricing_markup_multiplier
        : null,
    rounding: normalizePricingRounding(shop.pricing_rounding),
  };
}

export function getActiveShop(db: StudioDb): Shop | null {
  const activeId = getActiveShopId(db);
  if (activeId) {
    const shop = getShop(db, activeId);
    if (shop) return shop;
  }
  const first = listShops(db)[0] ?? null;
  if (first) setActiveShopId(db, first.id);
  return first;
}

export async function saveShopSlotTemplate(
  db: StudioDb,
  shopId: string,
  slotId: string,
  buffer: Buffer | Uint8Array,
  fileName: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): Promise<{ key: string; fileName: string; url: string }> {
  requireShop(db, shopId);
  const store =
    options.assetStore ?? createAssetStore(options.dataDir);
  const safeSlot =
    slotId.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "slot";
  const cleaned = await cleanUploadedPhoto(buffer);
  const relPath = `shops/${shopId}/templates/${safeSlot}-${newId("tpl")}.${cleaned.ext}`;
  const storedKey = store.writeAsset(relPath, cleaned.buffer);
  const cleanLabel = (fileName || `${safeSlot}.${cleaned.ext}`).slice(0, 120);
  return {
    key: storedKey,
    fileName: cleanLabel,
    url: assetPublicUrl(storedKey),
  };
}

export async function saveShopInspoImages(
  shopId: string,
  files: ReadonlyArray<{ buffer: Buffer | Uint8Array; name?: string }>,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): Promise<{
  localPaths: string[];
  absolutePaths: string[];
  publicUrls: string[];
}> {
  if (files.length === 0) {
    throw new ValidationError("At least one inspiration image is required");
  }
  if (files.length > 4) {
    throw new ValidationError("Please upload at most 4 inspiration images");
  }
  const store =
    options.assetStore ?? createAssetStore(options.dataDir);
  const batchId = newId("inspo");
  const localPaths: string[] = [];
  const absolutePaths: string[] = [];
  const publicUrls: string[] = [];

  for (let i = 0; i < files.length; i += 1) {
    const cleaned = await cleanUploadedPhoto(files[i]!.buffer);
    const relPath = `shops/${shopId}/inspo/${batchId}/inspo-${i + 1}.${cleaned.ext}`;
    const stored = store.writeAsset(relPath, cleaned.buffer);
    localPaths.push(stored);
    absolutePaths.push(store.resolvePath(stored));
    publicUrls.push(assetPublicUrl(stored));
  }

  return { localPaths, absolutePaths, publicUrls };
}
