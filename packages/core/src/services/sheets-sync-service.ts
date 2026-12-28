import type { StudioDb } from "../db/client.js";
import { nowIso, type ProductRow } from "../db/schema.js";
import { resolveAltText } from "../domain/alt-text.js";
import { formatItemNumber } from "../domain/item-numbering.js";
import { orderGalleryPhotos } from "../domain/photo-order.js";
import { resolveExportPrice } from "../domain/pricing.js";
import { ValidationError } from "../errors.js";
import {
  APPS_SCRIPT_WEBHOOK_HINT,
  fetchAppsScriptWebhook,
  isAppsScriptWebhookUrl,
} from "../export/apps-script-webhook.js";
import { listDrafts } from "./draft-service.js";
import { listSceneVariants } from "./scene-service.js";
import { requireShop, resolveShopPricing } from "./shop-service.js";

export interface SheetsSyncItemPayload {
  product_id: string;
  id: string;
  item_number: number;
  shop_name: string;
  sheet_name: string;
  sourceTitle: string;
  source_url: string;
  edited_photos_ready: boolean;
  status: string;
  etsyCategory: string;
  etsyTitle: string;
  etsyDescription: string;
  etsyTags: string;
  supplier_price: string;
  quotation_price: string;
  listing_price: string;
  folder_name: string;
  alt_texts: string;
  last_synced: string;
}

export interface SheetsTestResult {
  ok: boolean;
  version: number | null;
  status: string;
  message: string;
}

export interface SheetsSyncResult {
  ok: boolean;
  syncedCount: number;
  skippedCount: number;
  details: unknown[];
}

function slugFolder(itemNumber: number, title: string): string {
  const num = String(Math.max(1, Math.floor(itemNumber))).padStart(3, "0");
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "listing";
  return `${num}-${slug}`;
}

function toDisplayStatus(raw: string): string {
  if (raw === "published") return "Published";
  if (raw === "approved") return "Approved";
  return "Draft";
}

export async function testSheetsWebhook(
  webhookUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<SheetsTestResult> {
  const trimmed = webhookUrl.trim();
  if (!isAppsScriptWebhookUrl(trimmed)) {
    throw new ValidationError(
      `Invalid Google Sheets webhook URL. ${APPS_SCRIPT_WEBHOOK_HINT}`
    );
  }

  const res = await fetchAppsScriptWebhook(trimmed, { method: "GET" }, fetchImpl);
  if (!res.ok) {
    throw new Error(`Webhook test failed with HTTP ${res.status}`);
  }
  const json = (await res.json().catch(() => null)) as
    | { status?: string; version?: number; message?: string }
    | null;

  return {
    ok: true,
    version: typeof json?.version === "number" ? json.version : null,
    status: typeof json?.status === "string" ? json.status : "online",
    message:
      typeof json?.message === "string"
        ? json.message
        : "Connected to Google Apps Script webhook.",
  };
}

/**
 * Builds v4-compatible row payloads for Google Sheets sync.
 * Intentionally omits `photos` because Apps Script runs in Google's cloud
 * and cannot fetch local `127.0.0.1` asset URLs; export photos via ZIP or Direct Export Folder.
 */
export function buildSheetsSyncPayload(
  db: StudioDb,
  shopId: string,
  productIds?: readonly string[]
): { items: SheetsSyncItemPayload[]; skippedCount: number } {
  const shop = requireShop(db, shopId);
  const pricing = resolveShopPricing(shop);
  const syncedAt = nowIso().replace("T", " ").slice(0, 19);

  let rows: ProductRow[];
  if (productIds && productIds.length > 0) {
    const placeholders = productIds.map(() => "?").join(",");
    rows = db
      .prepare(
        `SELECT * FROM products
         WHERE shop_id = ? AND trashed_at IS NULL AND id IN (${placeholders})
         ORDER BY item_number ASC`
      )
      .all(shopId, ...productIds) as unknown as ProductRow[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM products
         WHERE shop_id = ? AND trashed_at IS NULL
         ORDER BY item_number ASC`
      )
      .all(shopId) as unknown as ProductRow[];
  }

  const items: SheetsSyncItemPayload[] = [];
  let skippedCount = 0;

  for (const row of rows) {
    const drafts = listDrafts(db, row.id);
    const approvedDraft = drafts.find((d) => d.review_status === "approved");
    if (!approvedDraft || !approvedDraft.title.trim()) {
      skippedCount += 1;
      continue;
    }

    const gallery = orderGalleryPhotos(listSceneVariants(db, row.id));
    const altTexts = gallery
      .map((variant, idx) => {
        const text = resolveAltText(variant.alt_text, {
          listingTitle: approvedDraft.title,
          presetKey: variant.preset_key,
          position: idx + 1,
        });
        return `${idx + 1}. ${text}`;
      })
      .join("\n");

    const sellPrice = resolveExportPrice({
      quotationPrice: row.quotation_price ?? row.aliexpress_price,
      customListingPrice: row.custom_listing_price,
      markupMultiplier: pricing.markupMultiplier,
      rounding: pricing.rounding,
    });

    items.push({
      product_id: row.id,
      id: formatItemNumber(row.item_number),
      item_number: row.item_number,
      shop_name: shop.shop_name,
      sheet_name: shop.shop_name,
      sourceTitle: row.title,
      source_url: row.source_url,
      edited_photos_ready: Boolean(row.edited_photos_ready) || gallery.length > 0,
      status: toDisplayStatus(row.status),
      etsyCategory: approvedDraft.category,
      etsyTitle: approvedDraft.title,
      etsyDescription: approvedDraft.description,
      etsyTags: approvedDraft.tags.join(", "),
      supplier_price: row.aliexpress_price ?? "",
      quotation_price: row.quotation_price ?? "",
      listing_price: sellPrice,
      folder_name: slugFolder(row.item_number, approvedDraft.title),
      alt_texts: altTexts,
      last_synced: syncedAt,
    });
  }

  return { items, skippedCount };
}

export async function syncShopToGoogleSheets(
  db: StudioDb,
  shopId: string,
  productIds?: readonly string[],
  fetchImpl: typeof fetch = fetch
): Promise<SheetsSyncResult> {
  const shop = requireShop(db, shopId);
  const webhookUrl = shop.google_sheets_webhook_url.trim();
  if (!webhookUrl) {
    throw new ValidationError(
      `No Google Sheets webhook URL configured for "${shop.shop_name}".`
    );
  }
  if (!isAppsScriptWebhookUrl(webhookUrl)) {
    throw new ValidationError(
      `Invalid Google Sheets webhook URL. ${APPS_SCRIPT_WEBHOOK_HINT}`
    );
  }

  const { items, skippedCount } = buildSheetsSyncPayload(db, shopId, productIds);
  if (items.length === 0) {
    return { ok: true, syncedCount: 0, skippedCount, details: [] };
  }

  const res = await fetchAppsScriptWebhook(
    webhookUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    },
    fetchImpl
  );

  if (!res.ok) {
    throw new Error(`Google Sheets sync failed with HTTP ${res.status}`);
  }

  const json = (await res.json().catch(() => null)) as
    | { success?: boolean; details?: unknown[]; error?: string }
    | null;

  if (json && json.success === false) {
    throw new Error(json.error || "Google Sheets webhook returned success=false");
  }

  const now = nowIso();
  const stmt = db.prepare("UPDATE products SET last_synced_at = ? WHERE id = ?");
  for (const item of items) {
    stmt.run(now, item.product_id);
  }

  return {
    ok: true,
    syncedCount: items.length,
    skippedCount,
    details: Array.isArray(json?.details) ? json.details : [],
  };
}
