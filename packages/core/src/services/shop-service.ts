import type { StudioDb } from "../db/client.js";
import { newId, nowIso, safeJsonParse, type ShopRow } from "../db/schema.js";
import { createAssetStore, type AssetStore } from "../asset-store.js";
import {
  normalizePricingRounding,
  type PricingRounding,
} from "../domain/pricing.js";
import { NotFoundError, ValidationError } from "../errors.js";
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
  niche: string;
  voice: string;
  brand_profile: string;
  seo_rules: string;
  formatting_rules: string;
  description_structure: string;
  banned_language: string;
  policy_footer: string;
  scene_design_theme: string;
  scene_slots: SceneSlotConfig[];
  pricing_markup_multiplier: number | null;
  pricing_rounding: PricingRounding;
  created_at: string;
  updated_at: string;
}

export interface CreateShopInput {
  id?: string;
  shop_name: string;
  niche?: string;
  voice?: string;
  brand_profile?: string;
  seo_rules?: string;
  formatting_rules?: string;
  description_structure?: string;
  banned_language?: string;
  policy_footer?: string;
  scene_design_theme?: string;
  scene_slots?: SceneSlotConfig[];
  pricing_markup_multiplier?: number | null;
  pricing_rounding?: PricingRounding | string | null;
  setActive?: boolean;
}

export interface UpdateShopInput {
  shop_name?: string;
  niche?: string;
  voice?: string;
  brand_profile?: string;
  seo_rules?: string;
  formatting_rules?: string;
  description_structure?: string;
  banned_language?: string;
  policy_footer?: string;
  scene_design_theme?: string;
  scene_slots?: SceneSlotConfig[];
  pricing_markup_multiplier?: number | null;
  pricing_rounding?: PricingRounding | string | null;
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
    niche: row.niche,
    voice: row.voice,
    brand_profile: row.brand_profile,
    seo_rules: row.seo_rules,
    formatting_rules: row.formatting_rules,
    description_structure: row.description_structure,
    banned_language: row.banned_language,
    policy_footer: row.policy_footer,
    scene_design_theme: row.scene_design_theme,
    scene_slots: parseSlots(row.scene_slots_json),
    pricing_markup_multiplier:
      typeof row.pricing_markup_multiplier === "number" &&
      Number.isFinite(row.pricing_markup_multiplier) &&
      row.pricing_markup_multiplier > 0
        ? row.pricing_markup_multiplier
        : null,
    pricing_rounding: normalizePricingRounding(row.pricing_rounding),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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

  db.prepare(
    `INSERT INTO shops (
      id, shop_name, niche, voice, brand_profile, seo_rules,
      formatting_rules, description_structure, banned_language,
      policy_footer, scene_design_theme, scene_slots_json,
      pricing_markup_multiplier, pricing_rounding, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    input.niche?.trim() ?? "",
    input.voice?.trim() ?? "",
    input.brand_profile?.trim() ?? "",
    input.seo_rules?.trim() ?? "",
    input.formatting_rules?.trim() ?? "",
    input.description_structure?.trim() ?? "",
    input.banned_language?.trim() ?? "",
    input.policy_footer?.trim() ?? "",
    input.scene_design_theme?.trim() ?? "",
    JSON.stringify(slots),
    markup,
    rounding,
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

  db.prepare(
    `UPDATE shops SET
      shop_name = ?,
      niche = ?,
      voice = ?,
      brand_profile = ?,
      seo_rules = ?,
      formatting_rules = ?,
      description_structure = ?,
      banned_language = ?,
      policy_footer = ?,
      scene_design_theme = ?,
      scene_slots_json = ?,
      pricing_markup_multiplier = ?,
      pricing_rounding = ?,
      updated_at = ?
    WHERE id = ?`
  ).run(
    nextName,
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
    patch.scene_design_theme !== undefined
      ? patch.scene_design_theme.trim()
      : current.scene_design_theme,
    JSON.stringify(nextSlots),
    nextMarkup,
    nextRounding,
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
