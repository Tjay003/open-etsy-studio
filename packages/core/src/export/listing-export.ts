/**
 * Listing Export: builds a ZIP of `listing.xlsx` plus sanitized asset photos
 * in Gallery Order. Browser-safe: no `sharp` or `node:*` imports. Image fetch
 * and XLSX writer are injected so the exact same flow runs in browser and Node.
 */
import { formatItemNumber } from "../domain/item-numbering.js";
import { ETSY_MAX_PHOTOS } from "../domain/photo-order.js";
import { findJpegMetadataSegments, isJpeg } from "../jpeg-metadata.js";
import { runPool } from "../run-pool.js";

/** At most this many products per export. */
export const LISTING_EXPORT_MAX_ROWS = 50;
const FETCH_CONCURRENCY = 3;

export type ListingExportMode = "single" | "batch";

export interface ListingExportPhoto {
  variantId: string;
  /** 1-based Gallery Order position. */
  position: number;
  fileName: string;
  /** Local API URL, e.g. `/api/assets/<local_path>`. */
  storagePath: string;
  altText: string;
}

export interface ListingExportRow {
  productId: string;
  itemNumber: number;
  /** `<NNN>-<slug>`: the batch image folder and the single ZIP name. */
  folderName: string;
  title: string;
  description: string;
  tags: string[];
  /** Resolved price text, or "" when none. Never invented. */
  price: string;
  category: string;
  copyApproved: boolean;
  shopName: string;
  photos: ListingExportPhoto[];
}

export type SheetCell = string | { formula: string } | null;

export interface ListingExportProgress {
  done: number;
  total: number;
}

export interface BuildListingExportOptions {
  mode: ListingExportMode;
  fetchBytes: (storagePath: string) => Promise<Uint8Array | ArrayBuffer>;
  writeXlsx: (matrix: SheetCell[][]) => Promise<Uint8Array | ArrayBuffer>;
  onProgress?: (progress: ListingExportProgress) => void;
  /** Batch ZIP name; defaults to the first row's shop. */
  shopName?: string;
  now?: Date;
}

export interface ListingExportResult {
  bytes: Uint8Array;
  fileName: string;
  notes: string[];
  productCount: number;
  photoCount: number;
  /** Photos left out (download failed or metadata found). */
  missingPhotos: number;
}

const FOLDER_LABEL = "Open images folder";

/** `=HYPERLINK("target","label")` with `"` doubled inside both strings. */
export function hyperlinkFormula(target: string, label: string): string {
  const q = (s: string) => s.replace(/"/g, '""');
  return `=HYPERLINK("${q(target)}","${q(label)}")`;
}

function imagesFolder(row: ListingExportRow, mode: ListingExportMode): string {
  return mode === "batch" ? `images/${row.folderName}/` : "images/";
}

/** The photo's path inside the ZIP, also the relative link target in the sheet. */
export function listingPhotoPath(
  row: ListingExportRow,
  photo: ListingExportPhoto,
  mode: ListingExportMode
): string {
  return `${imagesFolder(row, mode)}${photo.fileName}`;
}

function assertRowLimit(rows: readonly ListingExportRow[]) {
  if (rows.length > LISTING_EXPORT_MAX_ROWS) {
    throw new Error(
      `A Listing Export holds at most ${LISTING_EXPORT_MAX_ROWS} listings (got ${rows.length}).`
    );
  }
}

function sortByItemNumber(rows: readonly ListingExportRow[]): ListingExportRow[] {
  return [...rows].sort(
    (a, b) => a.itemNumber - b.itemNumber || a.folderName.localeCompare(b.folderName)
  );
}

/**
 * The `listing.xlsx` cell matrix: a header row, then one row per product in
 * item-number order. Photo columns are sized to the product with the most
 * photos.
 */
function resolveExportRows(
  rows: readonly ListingExportRow[],
  mode: ListingExportMode
): ListingExportRow[] {
  const sorted = sortByItemNumber(rows);
  if (mode !== "batch") return sorted;
  const shopNames = new Set(
    sorted.map((r) => (r.shopName || "").trim().toLowerCase())
  );
  if (shopNames.size <= 1) return sorted;
  return sorted.map((row) => ({
    ...row,
    folderName: `${slugify(row.shopName || "shop")}-${row.folderName}`,
  }));
}

export function buildListingSheet(
  rows: readonly ListingExportRow[],
  mode: ListingExportMode,
  options: { missing?: ReadonlySet<string> } = {}
): SheetCell[][] {
  assertRowLimit(rows);
  const sorted = resolveExportRows(rows, mode);
  const maxPhotos = sorted.reduce((max, r) => Math.max(max, r.photos.length), 0);

  const header: SheetCell[] = [
    "Item",
    "Etsy Title",
    "Description",
    "Tags",
    "Price",
    "Category",
    "Photos folder",
  ];
  for (let i = 1; i <= maxPhotos; i++) {
    header.push(i === 1 ? "Photo 1 (main)" : `Photo ${i}`, `Alt text ${i}`);
  }

  const body = sorted.map((row) => {
    const cells: SheetCell[] = [
      formatItemNumber(row.itemNumber),
      row.title,
      row.description,
      row.tags.join(", "),
      row.price ?? "",
      row.category,
      { formula: hyperlinkFormula(imagesFolder(row, mode), FOLDER_LABEL) },
    ];
    for (let i = 0; i < maxPhotos; i++) {
      const photo = row.photos[i];
      if (!photo) {
        cells.push(null, null);
        continue;
      }
      const path = listingPhotoPath(row, photo, mode);
      cells.push(
        options.missing?.has(path)
          ? `Missing: ${photo.fileName}`
          : { formula: hyperlinkFormula(path, photo.fileName) },
        photo.altText
      );
    }
    return cells;
  });

  return [header, ...body];
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "shop"
  );
}

function toBytes(data: Uint8Array | ArrayBuffer): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function buildListingExportZip(
  rows: readonly ListingExportRow[],
  options: BuildListingExportOptions
): Promise<ListingExportResult> {
  const { mode, fetchBytes, writeXlsx, onProgress } = options;
  assertRowLimit(rows);
  if (rows.length === 0) throw new Error("Nothing to export.");
  if (mode === "single" && rows.length !== 1) {
    throw new Error("A single Listing Export holds exactly one listing.");
  }

  const sorted = resolveExportRows(rows, mode);
  const notes: string[] = [];
  const missing = new Set<string>();
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();

  for (const row of sorted) {
    const label = `${formatItemNumber(row.itemNumber)} ${row.title}`.trim();
    if (!row.copyApproved) {
      notes.push(`${label}: copy is not approved yet; the latest draft was exported.`);
    }
    if (row.photos.length === 0) {
      notes.push(`${label}: no approved photos.`);
    }
    if (row.photos.length > ETSY_MAX_PHOTOS) {
      notes.push(
        `${label}: ${row.photos.length} photos. Etsy shows at most ${ETSY_MAX_PHOTOS}; all are included.`
      );
    }
  }

  const jobs = sorted.flatMap((row) =>
    row.photos.map((photo) => ({
      row,
      photo,
      path: listingPhotoPath(row, photo, mode),
    }))
  );
  let done = 0;
  onProgress?.({ done, total: jobs.length });

  const results = await runPool(jobs, FETCH_CONCURRENCY, async (job) => {
    try {
      return toBytes(await fetchBytes(job.photo.storagePath));
    } finally {
      done++;
      onProgress?.({ done, total: jobs.length });
    }
  });

  results.forEach((result, i) => {
    const { row, path } = jobs[i];
    const label = `${formatItemNumber(row.itemNumber)} ${row.title}`.trim();
    if (result.status === "rejected") {
      missing.add(path);
      notes.push(
        `${label}: ${path} could not be downloaded (${reason(result.reason)}). Left out.`
      );
      return;
    }
    const bytes = result.value;
    const found = isJpeg(bytes) ? findJpegMetadataSegments(bytes) : [];
    if (found.length > 0) {
      missing.add(path);
      notes.push(
        `${label}: ${path} carries photo metadata (${found.join(", ")}). Left out.`
      );
      return;
    }
    zip.file(path, bytes);
  });

  zip.file(
    "listing.xlsx",
    toBytes(await writeXlsx(buildListingSheet(sorted, mode, { missing })))
  );
  if (notes.length > 0) zip.file("export-notes.txt", `${notes.join("\n")}\n`);

  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  const date = (options.now ?? new Date()).toISOString().slice(0, 10);
  const fileName =
    mode === "single"
      ? `listing-${sorted[0].folderName}.zip`
      : `listings-${slugify(options.shopName ?? sorted[0].shopName ?? "")}-${date}.zip`;

  return {
    bytes,
    fileName,
    notes,
    productCount: sorted.length,
    photoCount: jobs.length - missing.size,
    missingPhotos: missing.size,
  };
}

export interface ListingExportToast {
  tone: "ok" | "info";
  title: string;
  detail: string;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Toast copy for a finished export. */
export function listingExportToast(
  result: ListingExportResult,
  mode: ListingExportMode
): ListingExportToast {
  const counts = `${plural(result.productCount, "listing")} · ${plural(result.photoCount, "photo")}`;
  const lead =
    mode === "batch" ? `Exported ${plural(result.productCount, "listing")}` : "Exported";
  if (result.missingPhotos > 0) {
    const missing = `${plural(result.missingPhotos, "photo")} missing`;
    return {
      tone: "info",
      title: mode === "batch" ? `${lead} · ${missing}` : `${lead} with ${missing}`,
      detail: `${result.fileName}: see export-notes.txt in the ZIP.`,
    };
  }
  if (result.notes.length > 0) {
    return {
      tone: "info",
      title: mode === "batch" ? lead : `Exported ${result.fileName}`,
      detail: `${counts}. Notes are in export-notes.txt in the ZIP.`,
    };
  }
  return {
    tone: "ok",
    title: mode === "batch" ? lead : `Exported ${result.fileName}`,
    detail: counts,
  };
}
