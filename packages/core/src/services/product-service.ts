import type { StudioDb } from "../db/client.js";
import { withTransaction } from "../db/client.js";
import {
  newId,
  nowIso,
  safeJsonParse,
  type ProductImageRow,
  type ProductRow,
} from "../db/schema.js";
import {
  assetPublicUrl,
  createAssetStore,
  type AssetStore,
} from "../asset-store.js";
import { resolveAltText } from "../domain/alt-text.js";
import type {
  ImageRole,
  ProductSourceKind,
  ProductStatus,
  TaskKind,
} from "../domain/etsy-rules.js";
import {
  cleanProductSourceUrl,
  extractAliExpressId,
  formatItemNumber,
} from "../domain/item-numbering.js";
import { resolveListedToggleStatus } from "../domain/listed-status.js";
import {
  galleryFileName,
  orderGalleryPhotos,
} from "../domain/photo-order.js";
import {
  resolveExportPrice,
  resolveListingPrice,
  type ResolvedListingPrice,
} from "../domain/pricing.js";
import type { ListingExportRow } from "../export/listing-export.js";
import type { ListingQualityReport } from "../copywriting/quality-eval.js";
import {
  evaluateSiblingOverlap,
  type SiblingOverlapWarning,
} from "../copywriting/sibling-overlap.js";
import { NotFoundError, ValidationError } from "../errors.js";
import {
  computeEvidenceFingerprint,
  prepareEvidenceSheet,
  type EvidenceImageInput,
  type EvidenceSheetResult,
} from "../evidence-sheet.js";
import { downloadRemoteImage, normalizeImageUrl } from "../image-fetch.js";
import { cleanUploadedPhoto } from "../image-metadata-scrubber.js";
import { runPool } from "../run-pool.js";
import { resolveEffectiveSceneSlots } from "../scene-blueprint.js";
import {
  findSiblingOverlapCandidates,
  getLatestDraft,
  listDrafts,
  type ListingDraft,
} from "./draft-service.js";
import {
  getPromptPack,
  listSceneVariants,
  type ScenePromptPack,
  type SceneVariant,
} from "./scene-service.js";
import { requireShop, resolveShopPricing, type Shop } from "./shop-service.js";
import {
  enqueueTasks,
  listTasks,
  type AgentTask,
} from "./task-queue-service.js";

export interface Product {
  id: string;
  shop_id: string;
  item_number: number;
  source_kind: ProductSourceKind;
  source_url: string;
  source_key: string | null;
  title: string;
  description_text: string;
  notes: string;
  aliexpress_price: string | null;
  quotation_price: string | null;
  custom_listing_price: string | null;
  status: ProductStatus;
  trashed_at: string | null;
  reference_image_id: string | null;
  sizing_image_ids: string[];
  edited_photos_ready: boolean;
  origin_product_id: string | null;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductImage {
  id: string;
  product_id: string;
  role: ImageRole;
  sort_index: number;
  local_path: string | null;
  remote_url: string | null;
  variation_name: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  created_at: string;
  url: string | null;
}

export interface ProductCounts {
  all: number;
  draft: number;
  approved: number;
  published: number;
  trashed: number;
}

export interface ProductSummary extends Product {
  formattedItemNumber: string;
  imageCounts: {
    total: number;
    main: number;
    description: number;
    variation: number;
  };
  sceneCount: number;
  approvedSceneCount: number;
  expectedSceneCount: number;
  missingSceneCount: number;
  missingSlotIds: string[];
  hasPromptPack: boolean;
  latestDraft: ListingDraft | null;
  latestTask: AgentTask | null;
  siblingShopNames: string[];
  thumbnailUrl: string | null;
  resolvedPrice: ResolvedListingPrice | null;
}

export interface ListProductsOptions {
  shopId?: string | null;
  status?: "all" | "draft" | "approved" | "published" | "trashed";
  search?: string | null;
}

export interface ListProductsResult {
  products: ProductSummary[];
  counts: ProductCounts;
  nextItemNumber: number;
}

export interface ContactSheetSummary {
  exists: boolean;
  localPath: string;
  publicUrl: string;
}

export interface ProductDetail {
  product: Product & {
    formattedItemNumber: string;
    resolvedPrice: ResolvedListingPrice | null;
    shopName: string;
    siblingShopNames: string[];
  };
  shop: Shop;
  images: ProductImage[];
  drafts: ListingDraft[];
  latestDraft: ListingDraft | null;
  variants: SceneVariant[];
  galleryPhotos: SceneVariant[];
  promptPack: ScenePromptPack | null;
  tasks: AgentTask[];
  siblingOverlap: SiblingOverlapWarning | null;
  qualityReport: ListingQualityReport | null;
  contactSheet: ContactSheetSummary | null;
}

export interface CreateProductImageInput {
  role?: ImageRole;
  sort_index?: number;
  variation_name?: string | null;
  remote_url?: string | null;
  buffer?: Buffer | Uint8Array | null;
}

export interface CreateProductInput {
  shopId: string;
  itemNumber?: number | null;
  sourceKind?: ProductSourceKind;
  sourceUrl?: string;
  sourceKey?: string | null;
  title?: string;
  descriptionText?: string;
  notes?: string;
  aliexpressPrice?: string | null;
  quotationPrice?: string | null;
  customListingPrice?: string | null;
  referenceImageId?: string | null;
  sizingImageIds?: string[];
  images?: CreateProductImageInput[];
  downloadRemoteImages?: boolean;
  autoQueueTask?: boolean | TaskKind;
  dataDir?: string | null;
  assetStore?: AssetStore;
}

export interface UpdateProductInput {
  title?: string;
  description_text?: string;
  notes?: string;
  source_url?: string;
  aliexpress_price?: string | null;
  quotation_price?: string | null;
  custom_listing_price?: string | null;
  status?: ProductStatus;
  reference_image_id?: string | null;
  sizing_image_ids?: string[];
  edited_photos_ready?: boolean;
  trashed_at?: string | null;
}

export interface BuildContactSheetResult {
  localPath: string;
  absolutePath: string;
  publicUrl: string;
  tilesCount: number;
  width: number;
  height: number;
  tileSize?: number;
  columns?: number;
  dedupedCount?: number;
  detailSheetPath?: string | null;
  detailSheetAbsolutePath?: string | null;
  detailSheetPublicUrl?: string | null;
  detailSheetTilePositions?: number[];
  manifest: EvidenceSheetResult["manifest"];
  cached?: boolean;
  sizingImages: Array<{
    id: string;
    role: ImageRole;
    local_path: string | null;
    remote_url: string | null;
    publicUrl: string | null;
  }>;
}

function getStore(options: { dataDir?: string | null; assetStore?: AssetStore }): AssetStore {
  return options.assetStore ?? createAssetStore(options.dataDir);
}

function mapProductRow(row: ProductRow): Product {
  const sizing = safeJsonParse<unknown>(row.sizing_image_ids_json, []);
  return {
    id: row.id,
    shop_id: row.shop_id,
    item_number: row.item_number,
    source_kind: (row.source_kind as ProductSourceKind) || "manual",
    source_url: row.source_url,
    source_key: row.source_key,
    title: row.title,
    description_text: row.description_text,
    notes: row.notes,
    aliexpress_price: row.aliexpress_price,
    quotation_price: row.quotation_price,
    custom_listing_price: row.custom_listing_price,
    status: (row.status as ProductStatus) || "draft",
    trashed_at: row.trashed_at,
    reference_image_id: row.reference_image_id,
    sizing_image_ids: Array.isArray(sizing)
      ? sizing.filter((s): s is string => typeof s === "string")
      : [],
    edited_photos_ready: Boolean(row.edited_photos_ready),
    origin_product_id: row.origin_product_id,
    last_synced_at: row.last_synced_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapProductImageRow(row: ProductImageRow): ProductImage {
  return {
    id: row.id,
    product_id: row.product_id,
    role: (row.role as ImageRole) || "main",
    sort_index: row.sort_index,
    local_path: row.local_path,
    remote_url: row.remote_url,
    variation_name: row.variation_name,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    created_at: row.created_at,
    url: row.local_path ? assetPublicUrl(row.local_path) : row.remote_url,
  };
}

function requireProductRow(db: StudioDb, productId: string): ProductRow {
  const row = db
    .prepare("SELECT * FROM products WHERE id = ?")
    .get(productId) as unknown as ProductRow | undefined;
  if (!row) throw new NotFoundError("Product");
  return row;
}

function computeNextItemNumber(db: StudioDb, shopId: string): number {
  const row = db
    .prepare(
      "SELECT COALESCE(MAX(item_number), 0) AS max_num FROM products WHERE shop_id = ?"
    )
    .get(shopId) as { max_num: number };
  const shopRow = db
    .prepare("SELECT next_item_number FROM shops WHERE id = ?")
    .get(shopId) as { next_item_number?: number } | undefined;
  const floor =
    typeof shopRow?.next_item_number === "number" &&
    Number.isInteger(shopRow.next_item_number) &&
    shopRow.next_item_number >= 1
      ? shopRow.next_item_number
      : 1;
  return Math.max(floor, (row?.max_num ?? 0) + 1);
}

function listSiblingShopNames(
  db: StudioDb,
  product: Pick<ProductRow, "id" | "shop_id" | "source_key" | "origin_product_id">
): string[] {
  const rootOrigin = product.origin_product_id ?? product.id;
  const rows = db
    .prepare(
      `SELECT DISTINCT s.shop_name
       FROM products p
       JOIN shops s ON s.id = p.shop_id
       WHERE p.shop_id != ?
         AND p.trashed_at IS NULL
         AND (
           (p.source_key IS NOT NULL AND p.source_key != '' AND p.source_key = ?)
           OR p.origin_product_id = ?
           OR p.id = ?
         )
       ORDER BY s.shop_name ASC`
    )
    .all(product.shop_id, product.source_key ?? "", rootOrigin, rootOrigin) as Array<{
    shop_name: string;
  }>;
  return rows.map((r) => r.shop_name);
}

function productFolderSlug(itemNumber: number, title: string): string {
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

function extFromLocalPath(localPath: string): string {
  const ext = localPath.split(".").pop()?.toLowerCase();
  if (ext === "png" || ext === "webp" || ext === "jpg" || ext === "jpeg") {
    return ext === "jpeg" ? "jpg" : ext;
  }
  return "jpg";
}

function contactSheetRelPath(shopId: string, productId: string): string {
  return `shops/${shopId}/products/${productId}/evidence/contact-sheet.jpg`;
}

function contactSheetMetaRelPath(shopId: string, productId: string): string {
  return `shops/${shopId}/products/${productId}/evidence/contact-sheet.meta.json`;
}

function detailSheetRelPath(shopId: string, productId: string): string {
  return `shops/${shopId}/products/${productId}/evidence/detail-sheet.jpg`;
}

/**
 * Returns enabled slot IDs not covered by approved scene variants.
 * Exact `preset_key` matches claim their slot first; unmatched variants
 * fill remaining uncovered slots positionally in order.
 */
export function computeMissingSlotIds(
  enabledSlots: ReadonlyArray<{ id: string }>,
  approvedVariants: ReadonlyArray<{ preset_key?: string | null }>
): string[] {
  const enabledIds = new Set(enabledSlots.map((s) => s.id));
  const covered = new Set<string>();
  let unmatchedCount = 0;

  for (const variant of approvedVariants) {
    const key = variant.preset_key?.trim() || "";
    if (key && enabledIds.has(key)) {
      covered.add(key);
    } else {
      unmatchedCount += 1;
    }
  }

  const missing: string[] = [];
  for (const slot of enabledSlots) {
    if (covered.has(slot.id)) continue;
    if (unmatchedCount > 0) {
      unmatchedCount -= 1;
      continue;
    }
    missing.push(slot.id);
  }
  return missing;
}

export function listProducts(
  db: StudioDb,
  options: ListProductsOptions = {}
): ListProductsResult {
  const shopId = options.shopId || null;
  const shopPricingCache = new Map<string, ReturnType<typeof resolveShopPricing>>();
  const shopSlotsCache = new Map<string, ReturnType<typeof resolveEffectiveSceneSlots>>();
  const ensureShopCaches = (id: string) => {
    if (!shopPricingCache.has(id) || !shopSlotsCache.has(id)) {
      const shop = requireShop(db, id);
      shopPricingCache.set(id, resolveShopPricing(shop));
      shopSlotsCache.set(id, resolveEffectiveSceneSlots(shop.scene_slots));
    }
  };
  const getPricing = (id: string) => {
    ensureShopCaches(id);
    return shopPricingCache.get(id)!;
  };
  const getSlots = (id: string) => {
    ensureShopCaches(id);
    return shopSlotsCache.get(id)!;
  };

  const countRows = (
    shopId
      ? db
          .prepare("SELECT status, trashed_at FROM products WHERE shop_id = ?")
          .all(shopId)
      : db.prepare("SELECT status, trashed_at FROM products").all()
  ) as Array<{ status: string; trashed_at: string | null }>;

  const counts: ProductCounts = {
    all: 0,
    draft: 0,
    approved: 0,
    published: 0,
    trashed: 0,
  };
  for (const r of countRows) {
    if (r.trashed_at) {
      counts.trashed += 1;
      continue;
    }
    counts.all += 1;
    if (r.status === "published") counts.published += 1;
    else if (r.status === "approved") counts.approved += 1;
    else counts.draft += 1;
  }

  const where: string[] = [];
  const params: string[] = [];

  if (shopId) {
    where.push("shop_id = ?");
    params.push(shopId);
  }

  const statusFilter = options.status ?? "all";
  if (statusFilter === "trashed") {
    where.push("trashed_at IS NOT NULL");
  } else {
    where.push("trashed_at IS NULL");
    if (statusFilter !== "all") {
      where.push("status = ?");
      params.push(statusFilter);
    }
  }

  const search = options.search?.trim() ?? "";
  if (search) {
    const like = `%${search}%`;
    const num = Number(search.replace(/^#/, ""));
    if (Number.isInteger(num) && num > 0) {
      where.push(
        "(title LIKE ? OR notes LIKE ? OR source_url LIKE ? OR item_number = ?)"
      );
      params.push(like, like, like, String(num));
    } else {
      where.push("(title LIKE ? OR notes LIKE ? OR source_url LIKE ?)");
      params.push(like, like, like);
    }
  }

  const sql = `SELECT * FROM products${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY item_number DESC, created_at DESC`;
  const rows = db.prepare(sql).all(...params) as unknown as ProductRow[];

  const products: ProductSummary[] = rows.map((row) => {
    const product = mapProductRow(row);
    const images = (
      db
        .prepare(
          "SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_index ASC, created_at ASC"
        )
        .all(row.id) as unknown as ProductImageRow[]
    ).map(mapProductImageRow);

    const imageCounts = {
      total: images.length,
      main: 0,
      description: 0,
      variation: 0,
    };
    for (const img of images) {
      if (img.role === "description") imageCounts.description += 1;
      else if (img.role === "variation") imageCounts.variation += 1;
      else imageCounts.main += 1;
    }

    const variants = listSceneVariants(db, row.id);
    const gallery = orderGalleryPhotos(variants);
    const refImage = product.reference_image_id
      ? images.find((i) => i.id === product.reference_image_id)
      : undefined;
    const thumbnailUrl =
      gallery[0]?.url ?? refImage?.url ?? images[0]?.url ?? null;

    const hasPromptPack = Boolean(
      db
        .prepare("SELECT 1 FROM scene_prompt_packs WHERE product_id = ? LIMIT 1")
        .get(row.id)
    );
    const latestDraft = getLatestDraft(db, row.id);
    const latestTask = listTasks(db, { productId: row.id, limit: 1 })[0] ?? null;
    const pricing = getPricing(row.shop_id);
    const slots = getSlots(row.shop_id);
    const missingSlotIds = computeMissingSlotIds(slots, gallery);

    return {
      ...product,
      formattedItemNumber: formatItemNumber(product.item_number),
      imageCounts,
      sceneCount: variants.length,
      approvedSceneCount: gallery.length,
      expectedSceneCount: slots.length,
      missingSceneCount: missingSlotIds.length,
      missingSlotIds,
      hasPromptPack,
      latestDraft,
      latestTask,
      siblingShopNames: listSiblingShopNames(db, row),
      thumbnailUrl,
      resolvedPrice: resolveListingPrice({
        quotationPrice: product.quotation_price ?? product.aliexpress_price,
        customListingPrice: product.custom_listing_price,
        markupMultiplier: pricing.markupMultiplier,
        rounding: pricing.rounding,
      }),
    };
  });

  const nextItemNumber = shopId ? computeNextItemNumber(db, shopId) : 1;
  return { products, counts, nextItemNumber };
}

export function getProductDetail(
  db: StudioDb,
  productId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): ProductDetail | null {
  const row = db
    .prepare("SELECT * FROM products WHERE id = ?")
    .get(productId) as unknown as ProductRow | undefined;
  if (!row) return null;

  const product = mapProductRow(row);
  const shop = requireShop(db, row.shop_id);
  const pricing = resolveShopPricing(shop);
  const images = (
    db
      .prepare(
        "SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_index ASC, created_at ASC"
      )
      .all(row.id) as unknown as ProductImageRow[]
  ).map(mapProductImageRow);

  const drafts = listDrafts(db, row.id);
  const latestDraft = drafts[0] ?? null;
  const variants = listSceneVariants(db, row.id);
  const galleryPhotos = orderGalleryPhotos(variants);
  const promptPack = getPromptPack(db, row.id);
  const tasks = listTasks(db, { productId: row.id, limit: 50 });

  const siblingOverlap = latestDraft
    ? evaluateSiblingOverlap(
        { title: latestDraft.title, tags: latestDraft.tags },
        findSiblingOverlapCandidates(db, row)
      )
    : null;

  const relSheet = contactSheetRelPath(row.shop_id, row.id);
  const store =
    options.assetStore ??
    (options.dataDir ? createAssetStore(options.dataDir) : null);
  const contactSheet: ContactSheetSummary | null = store
    ? {
        exists: store.assetExists(relSheet),
        localPath: relSheet,
        publicUrl: assetPublicUrl(relSheet),
      }
    : {
        exists: false,
        localPath: relSheet,
        publicUrl: assetPublicUrl(relSheet),
      };

  return {
    product: {
      ...product,
      formattedItemNumber: formatItemNumber(product.item_number),
      resolvedPrice: resolveListingPrice({
        quotationPrice: product.quotation_price ?? product.aliexpress_price,
        customListingPrice: product.custom_listing_price,
        markupMultiplier: pricing.markupMultiplier,
        rounding: pricing.rounding,
      }),
      shopName: shop.shop_name,
      siblingShopNames: listSiblingShopNames(db, row),
    },
    shop,
    images,
    drafts,
    latestDraft,
    variants,
    galleryPhotos,
    promptPack,
    tasks,
    siblingOverlap,
    qualityReport: latestDraft?.quality_report ?? null,
    contactSheet,
  };
}

export async function createProduct(
  db: StudioDb,
  input: CreateProductInput
): Promise<ProductDetail> {
  const shop = requireShop(db, input.shopId);
  const store = getStore(input);
  const productId = newId("prod");
  const now = nowIso();

  const rawSourceUrl = input.sourceUrl?.trim() ?? "";
  const cleanedUrl = rawSourceUrl ? cleanProductSourceUrl(rawSourceUrl) : "";
  const aliId = cleanedUrl ? extractAliExpressId(cleanedUrl) : null;
  const sourceKey =
    input.sourceKey?.trim() || aliId || (cleanedUrl || null);
  const sourceKind: ProductSourceKind =
    input.sourceKind ?? (aliId ? "aliexpress" : cleanedUrl ? "universal" : "manual");

  // Prepare & scrub images BEFORE opening the DB write transaction so async I/O stays outside SQLite locks.
  const preparedImages: Array<{
    id: string;
    role: ImageRole;
    sort_index: number;
    local_path: string | null;
    remote_url: string | null;
    variation_name: string | null;
    width: number | null;
    height: number | null;
    bytes: number | null;
  }> = [];
  const writtenPaths: string[] = [];

  const inputs = input.images ?? [];
  const imageResults = await runPool(inputs, 4, async (img, idx) => {
    const imgId = newId("img");
    const role: ImageRole = img.role ?? "main";
    const sortIndex = img.sort_index ?? idx;
    const variationName = img.variation_name?.trim() || null;
    const normalizedRemote = img.remote_url
      ? normalizeImageUrl(img.remote_url)
      : null;

    let rawBuffer: Buffer | null = null;
    if (img.buffer && img.buffer.length > 0) {
      rawBuffer = Buffer.isBuffer(img.buffer)
        ? img.buffer
        : Buffer.from(img.buffer);
    } else if (normalizedRemote && input.downloadRemoteImages !== false) {
      try {
        const fetched = await downloadRemoteImage(normalizedRemote);
        rawBuffer = fetched.buffer;
      } catch {
        rawBuffer = null;
      }
    }

    if (rawBuffer) {
      try {
        const cleaned = await cleanUploadedPhoto(rawBuffer);
        const relPath = `shops/${shop.id}/products/${productId}/raw/${imgId}.${cleaned.ext}`;
        const storedPath = store.writeAsset(relPath, cleaned.buffer);
        writtenPaths.push(storedPath);
        return {
          id: imgId,
          role,
          sort_index: sortIndex,
          local_path: storedPath,
          remote_url: normalizedRemote ?? img.remote_url ?? null,
          variation_name: variationName,
          width: cleaned.audit.width,
          height: cleaned.audit.height,
          bytes: cleaned.buffer.length,
        };
      } catch {
        if (!normalizedRemote) {
          throw new ValidationError("Uploaded product image could not be decoded");
        }
      }
    }

    if (!normalizedRemote && !img.remote_url) return null;

    return {
      id: imgId,
      role,
      sort_index: sortIndex,
      local_path: null,
      remote_url: normalizedRemote ?? img.remote_url ?? null,
      variation_name: variationName,
      width: null,
      height: null,
      bytes: null,
    };
  });

  for (const r of imageResults) {
    if (r.status === "rejected") {
      for (const p of writtenPaths) store.deleteAsset(p);
      throw r.reason;
    }
    if (r.value) preparedImages.push(r.value);
  }

  const defaultRefImageId =
    input.referenceImageId ??
    preparedImages.find((i) => i.role === "main")?.id ??
    preparedImages[0]?.id ??
    null;

  try {
    withTransaction(db, () => {
      const itemNumber =
        typeof input.itemNumber === "number" &&
        Number.isInteger(input.itemNumber) &&
        input.itemNumber > 0
          ? input.itemNumber
          : computeNextItemNumber(db, shop.id);

      db.prepare(
        `INSERT INTO products (
          id, shop_id, item_number, source_kind, source_url, source_key,
          title, description_text, notes, aliexpress_price, quotation_price,
          custom_listing_price, status, trashed_at, reference_image_id,
          sizing_image_ids_json, edited_photos_ready, origin_product_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?, 0, NULL, ?, ?)`
      ).run(
        productId,
        shop.id,
        itemNumber,
        sourceKind,
        cleanedUrl,
        sourceKey,
        input.title?.trim() ?? "",
        input.descriptionText?.trim() ?? "",
        input.notes?.trim() ?? "",
        input.aliexpressPrice?.trim() || null,
        input.quotationPrice?.trim() || null,
        input.customListingPrice?.trim() || null,
        defaultRefImageId,
        JSON.stringify(input.sizingImageIds ?? []),
        now,
        now
      );

      db.prepare(
        "UPDATE shops SET next_item_number = MAX(next_item_number, ?), updated_at = ? WHERE id = ?"
      ).run(itemNumber + 1, now, shop.id);

      const imgStmt = db.prepare(
        `INSERT INTO product_images (
          id, product_id, role, sort_index, local_path, remote_url,
          variation_name, width, height, bytes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const img of preparedImages) {
        imgStmt.run(
          img.id,
          productId,
          img.role,
          img.sort_index,
          img.local_path,
          img.remote_url,
          img.variation_name,
          img.width,
          img.height,
          img.bytes,
          now
        );
      }

      if (input.autoQueueTask) {
        const kind: TaskKind =
          typeof input.autoQueueTask === "string"
            ? input.autoQueueTask
            : "copywriting.create";
        enqueueTasks(db, [
          {
            shopId: shop.id,
            productId,
            kind,
            payload: { source: "import" },
          },
        ]);
      }
    });
  } catch (err) {
    for (const p of writtenPaths) store.deleteAsset(p);
    throw err;
  }

  return getProductDetail(db, productId, { assetStore: store })!;
}

export function updateProduct(
  db: StudioDb,
  productId: string,
  patch: UpdateProductInput
): Product {
  const row = requireProductRow(db, productId);
  const current = mapProductRow(row);

  const nextSourceUrl =
    patch.source_url !== undefined
      ? cleanProductSourceUrl(patch.source_url)
      : current.source_url;
  const nextSourceKey =
    patch.source_url !== undefined
      ? extractAliExpressId(nextSourceUrl) || (nextSourceUrl || null)
      : current.source_key;

  const shouldClearSync =
    patch.title !== undefined ||
    patch.source_url !== undefined ||
    patch.status !== undefined ||
    patch.quotation_price !== undefined ||
    patch.aliexpress_price !== undefined ||
    patch.custom_listing_price !== undefined ||
    patch.edited_photos_ready !== undefined;

  db.prepare(
    `UPDATE products SET
      title = ?,
      description_text = ?,
      notes = ?,
      source_url = ?,
      source_key = ?,
      aliexpress_price = ?,
      quotation_price = ?,
      custom_listing_price = ?,
      status = ?,
      reference_image_id = ?,
      sizing_image_ids_json = ?,
      edited_photos_ready = ?,
      trashed_at = ?,
      last_synced_at = ?,
      updated_at = ?
    WHERE id = ?`
  ).run(
    patch.title !== undefined ? patch.title.trim() : current.title,
    patch.description_text !== undefined
      ? patch.description_text.trim()
      : current.description_text,
    patch.notes !== undefined ? patch.notes.trim() : current.notes,
    nextSourceUrl,
    nextSourceKey,
    patch.aliexpress_price !== undefined
      ? patch.aliexpress_price?.trim() || null
      : current.aliexpress_price,
    patch.quotation_price !== undefined
      ? patch.quotation_price?.trim() || null
      : current.quotation_price,
    patch.custom_listing_price !== undefined
      ? patch.custom_listing_price?.trim() || null
      : current.custom_listing_price,
    patch.status !== undefined ? patch.status : current.status,
    patch.reference_image_id !== undefined
      ? patch.reference_image_id
      : current.reference_image_id,
    patch.sizing_image_ids !== undefined
      ? JSON.stringify(patch.sizing_image_ids)
      : JSON.stringify(current.sizing_image_ids),
    patch.edited_photos_ready !== undefined
      ? patch.edited_photos_ready
        ? 1
        : 0
      : current.edited_photos_ready
        ? 1
        : 0,
    patch.trashed_at !== undefined ? patch.trashed_at : current.trashed_at,
    shouldClearSync ? null : current.last_synced_at,
    nowIso(),
    productId
  );

  return mapProductRow(requireProductRow(db, productId));
}

export function deleteProductForever(
  db: StudioDb,
  productId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): { deleted: boolean } {
  const row = db
    .prepare("SELECT id, shop_id FROM products WHERE id = ?")
    .get(productId) as { id: string; shop_id: string } | undefined;
  if (!row) return { deleted: false };

  db.prepare("DELETE FROM products WHERE id = ?").run(productId);

  const store = getStore(options);
  store.deletePrefix(`shops/${row.shop_id}/products/${row.id}`);
  return { deleted: true };
}

export function bulkSetListed(
  db: StudioDb,
  productIds: readonly string[],
  nextListed: boolean
): Array<{ id: string; status: ProductStatus }> {
  if (!productIds.length) return [];
  const now = nowIso();
  return withTransaction(db, () => {
    const updated: Array<{ id: string; status: ProductStatus }> = [];
    for (const id of productIds) {
      const row = db
        .prepare("SELECT id, trashed_at FROM products WHERE id = ?")
        .get(id) as { id: string; trashed_at: string | null } | undefined;
      if (!row || row.trashed_at) continue;

      const hasApprovedDraft = Boolean(
        db
          .prepare(
            "SELECT 1 FROM listing_drafts WHERE product_id = ? AND review_status = 'approved' LIMIT 1"
          )
          .get(id)
      );
      const nextStatus = resolveListedToggleStatus({
        nextListed,
        hasApprovedDraft,
      });
      db.prepare("UPDATE products SET status = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        now,
        id
      );
      updated.push({ id, status: nextStatus });
    }
    return updated;
  });
}

export function bulkSetTrashed(
  db: StudioDb,
  productIds: readonly string[],
  trashed: boolean
): number {
  if (!productIds.length) return 0;
  const now = nowIso();
  const trashedAt = trashed ? now : null;
  return withTransaction(db, () => {
    let count = 0;
    const stmt = db.prepare(
      "UPDATE products SET trashed_at = ?, updated_at = ? WHERE id = ?"
    );
    for (const id of productIds) {
      const res = stmt.run(trashedAt, now, id);
      count += Number(res.changes);
    }
    return count;
  });
}

export function bulkDeleteForever(
  db: StudioDb,
  productIds: readonly string[],
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): number {
  let deleted = 0;
  for (const id of productIds) {
    if (deleteProductForever(db, id, options).deleted) deleted += 1;
  }
  return deleted;
}

export function bulkApproveDrafts(
  db: StudioDb,
  productIds: readonly string[]
): { approvedIds: string[]; skippedIds: string[] } {
  const approvedIds: string[] = [];
  const skippedIds: string[] = [];
  const now = nowIso();

  withTransaction(db, () => {
    for (const productId of productIds) {
      const prod = db
        .prepare("SELECT id, status, trashed_at FROM products WHERE id = ?")
        .get(productId) as
        | { id: string; status: string; trashed_at: string | null }
        | undefined;
      if (!prod || prod.trashed_at) {
        skippedIds.push(productId);
        continue;
      }

      const latest = getLatestDraft(db, productId);
      if (!latest) {
        skippedIds.push(productId);
        continue;
      }

      db.prepare(
        `UPDATE listing_drafts
         SET review_status = CASE WHEN id = ? THEN 'approved' ELSE 'needs_review' END,
             updated_at = ?
         WHERE product_id = ? AND (id = ? OR review_status = 'approved')`
      ).run(latest.id, now, productId, latest.id);

      const nextStatus = prod.status === "published" ? "published" : "approved";
      db.prepare(
        "UPDATE products SET status = ?, last_synced_at = NULL, updated_at = ? WHERE id = ?"
      ).run(nextStatus, now, productId);
      approvedIds.push(productId);
    }
  });

  return { approvedIds, skippedIds };
}

export function resetBuilt(
  db: StudioDb,
  productId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): ProductDetail {
  const row = requireProductRow(db, productId);
  const store = getStore(options);

  withTransaction(db, () => {
    db.prepare("DELETE FROM listing_drafts WHERE product_id = ?").run(productId);
    db.prepare("DELETE FROM scene_variants WHERE product_id = ?").run(productId);
    db.prepare("DELETE FROM scene_prompt_packs WHERE product_id = ?").run(productId);
    db.prepare("DELETE FROM agent_tasks WHERE product_id = ?").run(productId);
    db.prepare(
      "UPDATE products SET status = 'draft', edited_photos_ready = 0, last_synced_at = NULL, updated_at = ? WHERE id = ?"
    ).run(nowIso(), productId);
  });

  store.deletePrefix(`shops/${row.shop_id}/products/${row.id}/scenes`);
  store.deletePrefix(`shops/${row.shop_id}/products/${row.id}/evidence`);

  return getProductDetail(db, productId, { assetStore: store })!;
}

export function cloneProductToShop(
  db: StudioDb,
  productId: string,
  targetShopId: string,
  options: { dataDir?: string | null; assetStore?: AssetStore } = {}
): ProductDetail {
  const sourceRow = requireProductRow(db, productId);
  const source = mapProductRow(sourceRow);
  const targetShop = requireShop(db, targetShopId);
  const store = getStore(options);

  const sourceImages = db
    .prepare(
      "SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_index ASC, created_at ASC"
    )
    .all(productId) as unknown as ProductImageRow[];

  const newProductId = newId("prod");
  const now = nowIso();
  const originProductId = source.origin_product_id ?? source.id;
  const imageIdMap = new Map<string, string>();
  const copiedPaths: string[] = [];

  const clonedImages: Array<{
    id: string;
    role: string;
    sort_index: number;
    local_path: string | null;
    remote_url: string | null;
    variation_name: string | null;
    width: number | null;
    height: number | null;
    bytes: number | null;
  }> = [];

  try {
    for (const img of sourceImages) {
      const newImgId = newId("img");
      imageIdMap.set(img.id, newImgId);
      let newLocalPath: string | null = null;
      if (img.local_path && store.assetExists(img.local_path)) {
        const ext = extFromLocalPath(img.local_path);
        const destRel = `shops/${targetShop.id}/products/${newProductId}/raw/${newImgId}.${ext}`;
        newLocalPath = store.copyAsset(img.local_path, destRel);
        copiedPaths.push(newLocalPath);
      }
      clonedImages.push({
        id: newImgId,
        role: img.role,
        sort_index: img.sort_index,
        local_path: newLocalPath,
        remote_url: img.remote_url,
        variation_name: img.variation_name,
        width: img.width,
        height: img.height,
        bytes: img.bytes,
      });
    }

    const mappedRefId = source.reference_image_id
      ? imageIdMap.get(source.reference_image_id) ?? null
      : null;
    const mappedSizingIds = source.sizing_image_ids
      .map((oldId) => imageIdMap.get(oldId))
      .filter((id): id is string => Boolean(id));

    withTransaction(db, () => {
      const nextItemNum = computeNextItemNumber(db, targetShop.id);
      db.prepare(
        `INSERT INTO products (
          id, shop_id, item_number, source_kind, source_url, source_key,
          title, description_text, notes, aliexpress_price, quotation_price,
          custom_listing_price, status, trashed_at, reference_image_id,
          sizing_image_ids_json, edited_photos_ready, origin_product_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'draft', NULL, ?, ?, 0, ?, ?, ?)`
      ).run(
        newProductId,
        targetShop.id,
        nextItemNum,
        source.source_kind,
        source.source_url,
        source.source_key,
        source.title,
        source.description_text,
        source.notes,
        source.aliexpress_price,
        source.quotation_price,
        mappedRefId,
        JSON.stringify(mappedSizingIds),
        originProductId,
        now,
        now
      );

      db.prepare(
        "UPDATE shops SET next_item_number = MAX(next_item_number, ?), updated_at = ? WHERE id = ?"
      ).run(nextItemNum + 1, now, targetShop.id);

      const imgStmt = db.prepare(
        `INSERT INTO product_images (
          id, product_id, role, sort_index, local_path, remote_url,
          variation_name, width, height, bytes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const img of clonedImages) {
        imgStmt.run(
          img.id,
          newProductId,
          img.role,
          img.sort_index,
          img.local_path,
          img.remote_url,
          img.variation_name,
          img.width,
          img.height,
          img.bytes,
          now
        );
      }
    });
  } catch (err) {
    for (const p of copiedPaths) store.deleteAsset(p);
    throw err;
  }

  return getProductDetail(db, newProductId, { assetStore: store })!;
}

interface ContactSheetMeta {
  fingerprint: string;
  tilesCount: number;
  width: number;
  height: number;
  tileSize?: number;
  columns?: number;
  dedupedCount?: number;
  detailSheetPath?: string | null;
  detailSheetTilePositions?: number[];
  manifest: EvidenceSheetResult["manifest"];
  builtAt: string;
}

export async function buildProductContactSheet(
  db: StudioDb,
  productId: string,
  options: {
    dataDir?: string | null;
    assetStore?: AssetStore;
    allowRemoteFetch?: boolean;
    forceRebuild?: boolean;
  } = {}
): Promise<BuildContactSheetResult> {
  const row = requireProductRow(db, productId);
  const product = mapProductRow(row);
  const store = getStore(options);
  const imgRows = db
    .prepare(
      "SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_index ASC, created_at ASC"
    )
    .all(productId) as unknown as ProductImageRow[];

  const evidenceImages: EvidenceImageInput[] = imgRows.map((img) => ({
    id: img.id,
    role: (img.role as ImageRole) || "main",
    sort_index: img.sort_index,
    local_path: img.local_path,
    remote_url: img.remote_url,
    variation_name: img.variation_name,
  }));

  const relPath = contactSheetRelPath(row.shop_id, row.id);
  const metaRelPath = contactSheetMetaRelPath(row.shop_id, row.id);
  const fingerprint = computeEvidenceFingerprint(
    evidenceImages,
    product.reference_image_id,
    product.sizing_image_ids
  );

  const sizingSet = new Set(product.sizing_image_ids);
  const sizingImages = imgRows
    .filter((img) => sizingSet.has(img.id))
    .map((img) => ({
      id: img.id,
      role: (img.role as ImageRole) || "main",
      local_path: img.local_path,
      remote_url: img.remote_url,
      publicUrl: img.local_path ? assetPublicUrl(img.local_path) : img.remote_url,
    }));

  if (
    !options.forceRebuild &&
    store.assetExists(relPath) &&
    store.assetExists(metaRelPath)
  ) {
    try {
      const meta = JSON.parse(
        store.readAsset(metaRelPath).toString("utf8")
      ) as Partial<ContactSheetMeta>;
      if (
        meta.fingerprint === fingerprint &&
        typeof meta.tilesCount === "number" &&
        typeof meta.width === "number" &&
        typeof meta.height === "number" &&
        meta.manifest
      ) {
        const detailExists =
          typeof meta.detailSheetPath === "string" &&
          meta.detailSheetPath.length > 0 &&
          store.assetExists(meta.detailSheetPath);
        return {
          localPath: relPath,
          absolutePath: store.resolvePath(relPath),
          publicUrl: assetPublicUrl(relPath),
          tilesCount: meta.tilesCount,
          width: meta.width,
          height: meta.height,
          tileSize: meta.tileSize,
          columns: meta.columns,
          dedupedCount: meta.dedupedCount,
          detailSheetPath: detailExists ? meta.detailSheetPath : null,
          detailSheetAbsolutePath: detailExists
            ? store.resolvePath(meta.detailSheetPath!)
            : null,
          detailSheetPublicUrl: detailExists
            ? assetPublicUrl(meta.detailSheetPath!)
            : null,
          detailSheetTilePositions: detailExists
            ? meta.detailSheetTilePositions ?? []
            : [],
          manifest: meta.manifest,
          cached: true,
          sizingImages,
        };
      }
    } catch {
      // Corrupt sidecar metadata falls through to a fresh rebuild.
    }
  }

  const sheet = await prepareEvidenceSheet({
    productId,
    assetStore: store,
    referenceImageId: product.reference_image_id,
    sizingImageIds: product.sizing_image_ids,
    allowRemoteFetch: options.allowRemoteFetch ?? true,
    includeDetailSheet: true,
    dedupeNearIdentical: evidenceImages.length > 12,
    images: evidenceImages,
  });

  const storedPath = store.writeAsset(relPath, sheet.contactSheetBuffer);
  const absolutePath = store.resolvePath(storedPath);
  let storedDetailPath: string | null = null;
  let storedDetailAbs: string | null = null;
  if (sheet.detailSheetBuffer && sheet.detailSheetBuffer.length > 0) {
    storedDetailPath = store.writeAsset(
      detailSheetRelPath(row.shop_id, row.id),
      sheet.detailSheetBuffer
    );
    storedDetailAbs = store.resolvePath(storedDetailPath);
  }
  const metaPayload: ContactSheetMeta = {
    fingerprint,
    tilesCount: sheet.manifest.total_images,
    width: sheet.width,
    height: sheet.height,
    tileSize: sheet.tileSize,
    columns: sheet.columns,
    dedupedCount: sheet.dedupedCount,
    detailSheetPath: storedDetailPath,
    detailSheetTilePositions: sheet.detailSheetTilePositions ?? [],
    manifest: sheet.manifest,
    builtAt: nowIso(),
  };
  store.writeAsset(metaRelPath, Buffer.from(JSON.stringify(metaPayload, null, 2), "utf8"));

  return {
    localPath: storedPath,
    absolutePath,
    publicUrl: assetPublicUrl(storedPath),
    tilesCount: sheet.manifest.total_images,
    width: sheet.width,
    height: sheet.height,
    tileSize: sheet.tileSize,
    columns: sheet.columns,
    dedupedCount: sheet.dedupedCount,
    detailSheetPath: storedDetailPath,
    detailSheetAbsolutePath: storedDetailAbs,
    detailSheetPublicUrl: storedDetailPath ? assetPublicUrl(storedDetailPath) : null,
    detailSheetTilePositions: sheet.detailSheetTilePositions ?? [],
    manifest: sheet.manifest,
    cached: false,
    sizingImages,
  };
}

export function buildExportRows(
  db: StudioDb,
  productIds: readonly string[]
): ListingExportRow[] {
  const rows: ListingExportRow[] = [];
  for (const id of productIds) {
    const productRow = db
      .prepare("SELECT * FROM products WHERE id = ?")
      .get(id) as unknown as ProductRow | undefined;
    if (!productRow) continue;

    const product = mapProductRow(productRow);
    const shop = requireShop(db, product.shop_id);
    const pricing = resolveShopPricing(shop);
    const drafts = listDrafts(db, product.id);
    const approvedDraft = drafts.find((d) => d.review_status === "approved");
    const activeDraft = approvedDraft ?? drafts[0] ?? null;

    const title = activeDraft?.title ?? product.title;
    const description = activeDraft?.description ?? product.description_text;
    const tags = activeDraft?.tags ?? [];
    const category = activeDraft?.category ?? "";

    const gallery = orderGalleryPhotos(listSceneVariants(db, product.id));
    const photos = gallery.map((variant, idx) => {
      const position = idx + 1;
      const ext = extFromLocalPath(variant.local_path);
      const label = variant.preset_key ?? (position === 1 ? "main" : `photo-${position}`);
      return {
        variantId: variant.id,
        position,
        fileName: galleryFileName(position, label, ext),
        storagePath: variant.url,
        altText: resolveAltText(variant.alt_text, {
          listingTitle: title,
          presetKey: variant.preset_key,
          position,
        }),
      };
    });

    const price = resolveExportPrice({
      quotationPrice: product.quotation_price ?? product.aliexpress_price,
      customListingPrice: product.custom_listing_price,
      markupMultiplier: pricing.markupMultiplier,
      rounding: pricing.rounding,
    });

    rows.push({
      productId: product.id,
      itemNumber: product.item_number,
      folderName: productFolderSlug(product.item_number, title),
      title,
      description,
      tags,
      price,
      category,
      copyApproved: Boolean(approvedDraft),
      shopName: shop.shop_name,
      photos,
    });
  }
  return rows;
}
