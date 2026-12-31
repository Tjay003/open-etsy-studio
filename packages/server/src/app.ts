import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import JSZip from "jszip";
import { z, ZodError } from "zod";
import {
  approveDraft,
  buildExportRows,
  buildFlowAgentBrief,
  buildListingExportZip,
  buildProductContactSheet,
  bulkApproveDrafts,
  bulkDeleteForever,
  bulkSetListed,
  bulkSetTrashed,
  cancelAllQueuedTasks,
  updateTask,
  claimNextTask,
  cleanFileName,
  clearTaskHistory,
  cloneProductToShop,
  closeStudioDb,
  ConflictError,
  copyShopSceneSlots,
  createAssetStore,
  createProduct,
  createShop,
  deleteProductForever,
  deleteSceneVariant,
  deleteShop,
  DraftValidationError,
  enqueueTasks,
  ForbiddenError,
  galleryFileName,
  getActiveShop,
  getActiveShopId,
  getAgentHeartbeat,
  getDataDirSource,
  getDefaultRepoRoot,
  getDraft,
  getOrCreatePairingToken,
  getProductDetail,
  getSceneVariant,
  getShop,
  getStudioConfigPath,
  getTask,
  HEIC_UPLOAD_MESSAGE,
  inspectStorageFolder,
  isAgentConnected,
  isSetupCompleted,
  listProducts,
  listShops,
  listTasks,
  markSetupCompleted,
  MAX_UPLOAD_BYTES,
  migrateDataDir,
  mimeTypeForFormat,
  normalizeImageUrl,
  NotFoundError,
  nowIso,
  openStudioDb,
  orderGalleryPhotos,
  OVERSIZE_UPLOAD_MESSAGE,
  reapStaleProcessingTasks,
  removeMigratedDataDirSource,
  removeServerDiscovery,
  reorderScenes,
  requireShop,
  resetBuilt,
  resolveDataDir,
  resolveExportDir,
  retryTask,
  safeJsonParse,
  sanitizeImageBuffer,
  saveDraft,
  saveAgentHeartbeat,
  savePromptPack,
  saveSceneVariant,
  saveShopInspoImages,
  saveShopSlotTemplate,
  setActiveShopId,
  sniffImageType,
  syncShopToGoogleSheets,
  testSheetsWebhook,
  UnauthorizedError,
  UnsupportedImageSourceError,
  updateDraft,
  updateProduct,
  updateSceneVariant,
  updateShop,
  ValidationError,
  writeListingXlsx,
  writeServerDiscovery,
  writeStudioConfig,
  type AgentTask,
  type AssetStore,
  type CreateProductImageInput,
  type ImageRole,
  type ListingEvidenceV1,
  type ProductSourceKind,
  type ProductStatus,
  type SceneSlotConfig,
  type StudioDb,
  type TaskKind,
  type TaskStatus,
} from "@open-etsy-studio/core";
import { LiveBridgeHub } from "./bridge.js";
import {
  createCliWorkerService,
  type CliWorkerService,
} from "./cli-worker-service.js";
import {
  buildFlowManifest,
  createFlowService,
  type FlowConfigInput,
} from "./flow-service.js";
import { SSE_KEEPALIVE_INTERVAL_MS, StudioSseBus } from "./sse.js";

const DEFAULT_WEB_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../web/dist"
);

const DEFAULT_VERSION = "0.1.0";

export interface CreateStudioAppOptions {
  dataDir: string;
  db?: StudioDb;
  assetStore?: AssetStore;
  webDistDir?: string;
  port?: number;
  host?: string;
  internalToken?: string;
  version?: string;
  sseBus?: StudioSseBus;
  liveBridge?: LiveBridgeHub;
  flowRunnerScriptPath?: string;
}

export interface StudioAppContext {
  app: Hono;
  db: StudioDb;
  assetStore: AssetStore;
  sseBus: StudioSseBus;
  cliWorkerService?: CliWorkerService;
  liveBridge: LiveBridgeHub;
  internalToken: string;
  dataDir: string;
  port: number;
  setBoundAddress: (host: string, port: number) => void;
  close: () => void;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const ASSET_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function tokensMatch(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isLocalhostOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

function isConfiguredExtensionOrigin(origin: string): boolean {
  if (!origin.startsWith("chrome-extension://")) return false;
  const allowedExtId = process.env.OPEN_ETSY_STUDIO_EXTENSION_ID?.trim().toLowerCase();
  if (!allowedExtId) return false;
  return origin.toLowerCase() === `chrome-extension://${allowedExtId}`;
}

function isAllowedCorsOrigin(origin: string): boolean {
  return isLocalhostOrigin(origin) || isConfiguredExtensionOrigin(origin);
}

function isAllowedExtensionCorsOrigin(origin: string): boolean {
  if (!origin) return false;
  return origin.startsWith("chrome-extension://") || isLocalhostOrigin(origin);
}

function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const raw = hostHeader.trim().toLowerCase();
  let hostname: string;
  if (raw.startsWith("[")) {
    const closeIdx = raw.indexOf("]");
    if (closeIdx === -1) return false;
    hostname = raw.slice(0, closeIdx + 1);
  } else {
    const colonIdx = raw.indexOf(":");
    hostname = colonIdx === -1 ? raw : raw.slice(0, colonIdx);
  }
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

function extractRawPathname(rawUrl: string): string {
  const withoutOrigin = rawUrl.replace(/^https?:\/\/[^/?#]+/i, "");
  const queryIdx = withoutOrigin.search(/[?#]/);
  return queryIdx === -1 ? withoutOrigin : withoutOrigin.slice(0, queryIdx);
}

function isUploadedFile(entry: unknown): entry is File {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "arrayBuffer" in entry &&
    typeof (entry as File).arrayBuffer === "function" &&
    "size" in entry &&
    typeof (entry as File).size === "number"
  );
}

async function readMultipartFiles(formData: FormData): Promise<File[]> {
  const files = formData.getAll("files").filter(isUploadedFile);
  const fallback =
    files.length > 0 ? files : formData.getAll("file").filter(isUploadedFile);
  const nonEmpty = fallback.filter((f) => f.size > 0);
  for (const file of nonEmpty) {
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new ValidationError(OVERSIZE_UPLOAD_MESSAGE);
    }
  }
  return nonEmpty;
}

function getFormString(formData: FormData, key: string): string | undefined {
  const val = formData.get(key);
  if (typeof val !== "string") return undefined;
  return val;
}

function parseSizingIndexes(raw: string | undefined): number[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed = safeJsonParse<unknown>(trimmed, []);
    if (Array.isArray(parsed)) {
      return parsed
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n >= 0);
    }
    return [];
  }
  return trimmed
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

function decodeImageDataUrl(dataUrl: string): Buffer {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(dataUrl.trim());
  if (!match) {
    throw new ValidationError("Invalid image dataUrl");
  }
  const mime = (match[1] ?? "").toLowerCase();
  if (mime && !mime.startsWith("image/")) {
    throw new ValidationError("dataUrl must contain an image MIME type");
  }
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  const buffer = isBase64
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8");
  if (buffer.length === 0) {
    throw new ValidationError("Image dataUrl is empty");
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new ValidationError(OVERSIZE_UPLOAD_MESSAGE);
  }
  return buffer;
}

function parseOptionalMarkup(
  raw: number | string | null | undefined
): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw === "number") return raw;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ValidationError("Pricing markup multiplier must be a positive number");
  }
  return parsed;
}

function parseOptionalSceneSlots(
  sceneSlots: unknown,
  sceneSlotsJson: string | undefined
): SceneSlotConfig[] | undefined {
  if (Array.isArray(sceneSlots)) {
    return sceneSlots as SceneSlotConfig[];
  }
  if (typeof sceneSlotsJson === "string" && sceneSlotsJson.trim()) {
    const parsed = safeJsonParse<unknown>(sceneSlotsJson, null);
    if (!Array.isArray(parsed)) {
      throw new ValidationError("scene_slots_json must be a JSON array");
    }
    return parsed as SceneSlotConfig[];
  }
  return undefined;
}

function parseOptionalStringArray(
  arr: string[] | undefined,
  jsonStr: string | undefined
): string[] | undefined {
  if (Array.isArray(arr)) return arr;
  if (typeof jsonStr === "string" && jsonStr.trim()) {
    const parsed = safeJsonParse<unknown>(jsonStr, null);
    if (!Array.isArray(parsed)) {
      throw new ValidationError("sizing_image_ids_json must be a JSON array");
    }
    return parsed.map((v) => String(v));
  }
  return undefined;
}

function normalizePriceField(
  value: string | number | null | undefined
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function safeFileSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "listing"
  );
}

function extFromAssetPath(localPath: string): string {
  const ext = localPath.split(".").pop()?.toLowerCase();
  if (ext === "png" || ext === "webp" || ext === "jpg" || ext === "jpeg") {
    return ext === "jpeg" ? "jpg" : ext;
  }
  return "jpg";
}

function isInsideDir(rootDir: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(resolvedRoot + path.sep)
  );
}

const setupCompleteSchema = z.object({
  shopId: z.string().min(1).optional().nullable(),
});

const notifySchema = z.object({
  type: z.string().min(1),
  shopId: z.string().optional().nullable(),
  productId: z.string().optional().nullable(),
  taskId: z.string().optional().nullable(),
  message: z.string().optional(),
  payload: z.record(z.unknown()).optional(),
});

const heartbeatSchema = z.object({
  agentName: z.string().min(1),
  capabilities: z.array(z.string()).optional(),
  version: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
});

const agentWaitSchema = z.object({
  agentName: z.string().trim().min(1).max(100).optional().default("Live Agent"),
  capabilities: z.array(z.string().trim().min(1).max(60)).max(32).optional().default([]),
  version: z.string().trim().max(40).nullable().optional(),
  shopId: z.string().trim().min(1).nullable().optional(),
  kind: z.string().trim().min(1).max(80).nullable().optional(),
  timeoutMs: z.number().int().min(100).max(1_800_000).optional().default(240_000),
  autoClaim: z.boolean().optional().default(true),
});

const shopBaseSchema = {
  tagline: z.string().optional(),
  niche: z.string().optional(),
  voice: z.string().optional(),
  brand_profile: z.string().optional(),
  seo_rules: z.string().optional(),
  formatting_rules: z.string().optional(),
  description_structure: z.string().optional(),
  banned_language: z.string().optional(),
  policy_footer: z.string().optional(),
  require_policy_footer: z.boolean().optional(),
  google_sheets_webhook_url: z.string().optional(),
  scene_design_theme: z.string().optional(),
  scene_slots: z.array(z.record(z.unknown())).optional(),
  scene_slots_json: z.string().optional(),
  pricing_markup_multiplier: z.union([z.number(), z.string(), z.null()]).optional(),
  pricing_rounding: z.string().optional().nullable(),
  next_item_number: z.union([z.number(), z.string()]).optional(),
};

const createShopSchema = z.object({
  shop_name: z.string().min(1),
  setActive: z.boolean().optional(),
  ...shopBaseSchema,
});

const updateShopSchema = z.object({
  shop_name: z.string().min(1).optional(),
  ...shopBaseSchema,
});

const copySlotsSchema = z.object({
  sourceShopId: z.string().min(1),
});

const jsonProductImageSchema = z.object({
  url: z.string().optional(),
  remote_url: z.string().optional(),
  dataUrl: z.string().optional(),
  filename: z.string().optional(),
  role: z.enum(["main", "description", "variation"]).optional(),
  variation_name: z.string().optional().nullable(),
  isSizing: z.boolean().optional(),
  sort_index: z.number().int().min(0).optional(),
});

const createProductJsonSchema = z.object({
  shopId: z.string().optional(),
  itemNumber: z.number().int().positive().optional().nullable(),
  sourceKind: z.enum(["aliexpress", "universal", "manual", "clone"]).optional(),
  sourceUrl: z.string().optional(),
  source_url: z.string().optional(),
  title: z.string().optional(),
  descriptionText: z.string().optional(),
  description_text: z.string().optional(),
  notes: z.string().optional(),
  aliexpressPrice: z.union([z.string(), z.number(), z.null()]).optional(),
  aliexpress_price: z.union([z.string(), z.number(), z.null()]).optional(),
  quotationPrice: z.union([z.string(), z.number(), z.null()]).optional(),
  quotation_price: z.union([z.string(), z.number(), z.null()]).optional(),
  customListingPrice: z.union([z.string(), z.number(), z.null()]).optional(),
  custom_listing_price: z.union([z.string(), z.number(), z.null()]).optional(),
  sizingImageIds: z.array(z.string()).optional(),
  sizing_image_ids: z.array(z.string()).optional(),
  sizingIndexes: z.array(z.number().int().min(0)).optional(),
  images: z.array(jsonProductImageSchema).optional(),
  autoQueueTask: z.union([z.boolean(), z.string()]).optional(),
});

const updateProductSchema = z.object({
  title: z.string().optional(),
  description_text: z.string().optional(),
  notes: z.string().optional(),
  source_url: z.string().optional(),
  aliexpress_price: z.union([z.string(), z.number(), z.null()]).optional(),
  quotation_price: z.union([z.string(), z.number(), z.null()]).optional(),
  custom_listing_price: z.union([z.string(), z.number(), z.null()]).optional(),
  status: z.enum(["draft", "approved", "published"]).optional(),
  reference_image_id: z.string().nullable().optional(),
  sizing_image_ids: z.array(z.string()).optional(),
  sizing_image_ids_json: z.string().optional(),
  edited_photos_ready: z.union([z.boolean(), z.number()]).optional(),
  trashed_at: z.string().nullable().optional(),
  trashed: z.boolean().optional(),
});

const bulkListedSchema = z.object({
  productIds: z.array(z.string()),
  listed: z.boolean(),
});

const bulkTrashSchema = z.object({
  productIds: z.array(z.string()),
  trashed: z.boolean(),
});

const bulkDeleteSchema = z.object({
  productIds: z.array(z.string()),
});

const resetBuiltSchema = z.object({
  shopId: z.string().optional(),
  productIds: z.array(z.string()).optional(),
});

const cloneToShopSchema = z.object({
  targetShopId: z.string().min(1),
});

const exportListingDataSchema = z.object({
  productIds: z.array(z.string()),
});

const bulkApproveSchema = z.object({
  productIds: z.array(z.string()),
});

const storageInspectSchema = z.object({
  path: z.string().min(1),
});

const storageConfigUpdateSchema = z.object({
  dataDir: z.string().nullable().optional(),
  exportDir: z.string().nullable().optional(),
  mode: z.enum(["copy", "move", "switch"]).optional().default("copy"),
  overwrite: z.boolean().optional(),
});

const pickFolderSchema = z.object({
  initialPath: z.string().optional(),
});

const saveExportToDiskSchema = z.object({
  productIds: z.array(z.string()).min(1),
  exportDir: z.string().optional(),
  format: z.enum(["folder", "zip", "both"]).optional().default("both"),
});

const sheetsTestSchema = z.object({
  webhookUrl: z.string().optional(),
});

const sheetsSyncSchema = z.object({
  productIds: z.array(z.string()).optional(),
});

function parseOptionalNextItemNumber(
  raw: number | string | undefined
): number | undefined {
  if (raw === undefined) return undefined;
  const num = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError("Next item number must be an integer >= 1");
  }
  return num;
}

let activePickerChild: ChildProcess | null = null;

function pickNativeFolder(
  initialPath?: string,
  signal?: AbortSignal
): Promise<{
  supported: boolean;
  cancelled: boolean;
  path: string | null;
  reason?: string;
}> {
  if (activePickerChild && !activePickerChild.killed) {
    try {
      activePickerChild.kill();
    } catch {
      // Ignore kill error on previous picker.
    }
    activePickerChild = null;
  }

  return new Promise((resolve) => {
    const platform = process.platform;
    let cmd: string;
    let args: string[];

    if (platform === "win32") {
      const psScript = [
        "Add-Type -AssemblyName System.Windows.Forms",
        "[System.Windows.Forms.Application]::EnableVisualStyles()",
        "$owner = New-Object System.Windows.Forms.Form",
        "$owner.TopMost = $true",
        "$owner.Opacity = 0",
        "$owner.StartPosition = 'CenterScreen'",
        "$owner.ShowInTaskbar = $true",
        "$owner.Show()",
        "$owner.Activate()",
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
        "$d.Description = 'Select Open Etsy Studio folder'",
        "$d.ShowNewFolderButton = $true",
        "if ($env:OES_INITIAL_PATH -and (Test-Path -LiteralPath $env:OES_INITIAL_PATH)) { $d.SelectedPath = $env:OES_INITIAL_PATH }",
        "$result = $d.ShowDialog($owner)",
        "$owner.Close()",
        "$owner.Dispose()",
        "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
      ].join("; ");
      cmd = "powershell.exe";
      args = ["-NoProfile", "-STA", "-Command", psScript];
    } else if (platform === "darwin") {
      cmd = "osascript";
      args = ["-e", 'POSIX path of (choose folder with prompt "Select Open Etsy Studio folder")'];
    } else {
      cmd = "zenity";
      args = ["--file-selection", "--directory", "--title=Select Open Etsy Studio folder"];
    }

    let stdout = "";
    let settled = false;
    let child: ChildProcess | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (activePickerChild === child) activePickerChild = null;
    };

    const finish = (res: { supported: boolean; cancelled: boolean; path: string | null; reason?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const killChild = () => {
      if (child && !child.killed) {
        try {
          child.kill();
        } catch {
          // Ignore kill error.
        }
      }
    };

    const onAbort = () => {
      killChild();
      finish({ supported: true, cancelled: true, path: null });
    };

    const timer = setTimeout(() => {
      killChild();
      finish({ supported: true, cancelled: true, path: null, reason: "Folder picker timed out" });
    }, 120_000);
    timer.unref?.();

    if (signal) {
      if (signal.aborted) {
        finish({ supported: true, cancelled: true, path: null });
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env:
          platform === "win32"
            ? { ...process.env, OES_INITIAL_PATH: initialPath ?? "" }
            : process.env,
      });
      activePickerChild = child;
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.once("error", (err) => {
        finish({
          supported: false,
          cancelled: true,
          path: null,
          reason: err.message,
        });
      });
      child.once("close", (code) => {
        const picked = stdout.trim();
        if (code === 0 && picked) {
          finish({ supported: true, cancelled: false, path: path.resolve(picked) });
        } else {
          finish({ supported: true, cancelled: true, path: null });
        }
      });
    } catch (err) {
      finish({
        supported: false,
        cancelled: true,
        path: null,
        reason: err instanceof Error ? err.message : "Folder picker unavailable",
      });
    }
  });
}

const createDraftSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string()).default([]),
  category: z.string().default(""),
  evidence: z.array(z.record(z.unknown())).optional(),
  evidenceCount: z.number().int().min(0).optional(),
  created_by: z.string().optional(),
  createdBy: z.string().optional(),
  reviewStatus: z.enum(["needs_review", "approved", "rejected"]).optional(),
});

const updateDraftSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  category: z.string().optional(),
  evidence: z.array(z.record(z.unknown())).optional(),
  evidenceCount: z.number().int().min(0).optional(),
  reviewStatus: z.enum(["needs_review", "approved", "rejected"]).optional(),
});

const updateSceneSchema = z.object({
  preset_key: z.string().nullable().optional(),
  prompt: z.string().optional(),
  approved: z.boolean().optional(),
  position: z.number().int().min(1).nullable().optional(),
  alt_text: z.string().nullable().optional(),
});

const reorderScenesSchema = z.object({
  orderedIds: z.array(z.string()),
});

const promptPackSchema = z.object({
  mode: z.string().optional(),
  flow_reference_image_id: z.string().nullable().optional(),
  flowReferenceImageId: z.string().nullable().optional(),
  prompts: z.union([z.record(z.unknown()), z.array(z.unknown())]),
});

const enqueueTasksSchema = z.object({
  shopId: z.string().min(1),
  productIds: z.array(z.string()).optional(),
  productId: z.string().nullable().optional(),
  kind: z.string().min(1),
  payload: z.record(z.unknown()).optional(),
  progressMessage: z.string().optional(),
});

const cancelTasksSchema = z.object({
  shopId: z.string().optional(),
});

const flowRunSchema = z.object({
  productIds: z.array(z.string().min(1)).min(1),
  shopId: z.string().optional(),
  onlyMissingSlots: z.boolean().optional(),
  flowConfig: z.record(z.unknown()).optional(),
});

const extensionIngestSchema = z.object({
  shopId: z.string().optional(),
  sourceUrl: z.string().optional().default(""),
  title: z.string().optional().default("Clipped Product"),
  descriptionText: z.string().optional().default(""),
  price: z.union([z.string(), z.number(), z.null()]).optional(),
  notes: z.string().optional().default(""),
  images: z
    .array(
      z.object({
        url: z.string().optional(),
        dataUrl: z.string().optional(),
        filename: z.string().optional(),
        role: z.enum(["main", "description", "variation"]).optional().default("main"),
        isSizing: z.boolean().optional(),
        variation_name: z.string().optional().nullable(),
      })
    )
    .optional()
    .default([]),
  variants: z
    .array(
      z.object({
        url: z.string().optional(),
        dataUrl: z.string().optional(),
        name: z.string().optional().default(""),
      })
    )
    .optional()
    .default([]),
  autoQueueTask: z.union([z.boolean(), z.string()]).optional().default(false),
});

export function createStudioApp(options: CreateStudioAppOptions): StudioAppContext {
  const initialDataDir = resolveDataDir(options.dataDir);
  const ownsDb = !options.db;
  const runtime = {
    dataDir: initialDataDir,
    exportDir: resolveExportDir(),
    db: options.db ?? openStudioDb({ dataDir: initialDataDir }),
    assetStore: options.assetStore ?? createAssetStore(initialDataDir),
    ownsDb,
  };
  let db = runtime.db;
  let assetStore = runtime.assetStore;
  let dataDir = runtime.dataDir;
  const repoRoot = getDefaultRepoRoot();
  const configPath = getStudioConfigPath();
  const ownsSseBus = !options.sseBus;
  const sseBus = options.sseBus ?? new StudioSseBus();
  const ownsLiveBridge = !options.liveBridge;
  const liveBridge = options.liveBridge ?? new LiveBridgeHub();
  const flowService = createFlowService({
    db,
    assetStore,
    dataDir,
    sseBus,
    repoRoot: getDefaultRepoRoot(),
    runnerScriptPath: options.flowRunnerScriptPath,
  });
  const cliWorkerService = createCliWorkerService({
    db,
    assetStore,
    dataDir,
    sseBus,
    flowService,
  });
  const watchdogTimer = setInterval(() => {
    try {
      const reaped = reapStaleProcessingTasks(db);
      for (const t of reaped) {
        sseBus.broadcast({
          type: "task.updated",
          shopId: t.shop_id,
          productId: t.product_id,
          taskId: t.id,
          payload: { status: t.status, reaped: true },
        });
      }
    } catch {
      // Never crash server on watchdog tick.
    }
  }, 60_000);
  watchdogTimer.unref?.();
  const countQueuedTasks = () =>
    (
      db
        .prepare("SELECT COUNT(*) AS cnt FROM agent_tasks WHERE status = 'queued'")
        .get() as { cnt: number }
    ).cnt;
  const countProcessingTasks = () =>
    (
      db
        .prepare("SELECT COUNT(*) AS cnt FROM agent_tasks WHERE status = 'processing'")
        .get() as { cnt: number }
    ).cnt;
  const buildWaitTaskEnvelope = (task: AgentTask) => {
    const detail = task.product_id
      ? getProductDetail(db, task.product_id, { assetStore })
      : null;
    const shopRow = getShop(db, task.shop_id);
    return {
      product: detail
        ? {
            id: detail.product.id,
            item_number: detail.product.item_number,
            title: detail.product.title,
            status: detail.product.status,
            reference_image_id: detail.product.reference_image_id,
            sizing_image_ids: detail.product.sizing_image_ids,
            imageCount: detail.images.length,
            draftCount: detail.drafts.length,
            sceneCount: detail.variants.length,
          }
        : null,
      shop: shopRow
        ? {
            id: shopRow.id,
            shop_name: shopRow.shop_name,
            niche: shopRow.niche,
          }
        : null,
    };
  };
  const webDistDir = options.webDistDir
    ? path.resolve(options.webDistDir)
    : DEFAULT_WEB_DIST_DIR;
  let runtimePort = options.port ?? 4321;
  const host = options.host ?? "127.0.0.1";
  const initialServerHost =
    host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  let runtimeServerUrl = `http://${initialServerHost}:${runtimePort}`;
  const setBoundAddress = (boundHost: string, boundPort: number) => {
    runtimePort = boundPort;
    const h =
      boundHost === "0.0.0.0" || boundHost === "::" ? "127.0.0.1" : boundHost;
    runtimeServerUrl = `http://${h}:${boundPort}`;
  };
  const version = options.version ?? DEFAULT_VERSION;
  const internalToken = options.internalToken?.trim() || getOrCreatePairingToken(db);

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof NotFoundError) {
      return c.json({ error: err.message }, 404);
    }
    if (err instanceof UnauthorizedError) {
      return c.json({ error: err.message }, 401);
    }
    if (err instanceof ForbiddenError) {
      return c.json({ error: err.message }, 403);
    }
    if (err instanceof ConflictError) {
      return c.json({ error: err.message }, 409);
    }
    if (
      err instanceof UnsupportedImageSourceError ||
      err instanceof ValidationError ||
      err instanceof DraftValidationError
    ) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof ZodError) {
      const msg = err.issues
        .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
        .join("; ");
      return c.json({ error: msg || "Invalid request payload", issues: err.issues }, 400);
    }
    if (err instanceof SyntaxError) {
      return c.json({ error: "Invalid JSON request body" }, 400);
    }
    console.error("[studio-server] Unhandled error:", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.use("/api/*", async (c, next) => {
    const hostHeader = c.req.header("host");
    if (!isAllowedHostHeader(hostHeader)) {
      return c.json({ error: "Forbidden host header" }, 403);
    }
    return next();
  });

  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("origin");
    const pathname = c.req.path;
    const isExtensionOpenRoute =
      pathname === "/api/health" || pathname.startsWith("/api/extension/");
    const allowOrigin =
      origin &&
      (isAllowedCorsOrigin(origin) ||
        (isExtensionOpenRoute && isAllowedExtensionCorsOrigin(origin)));
    const allowCredentials = Boolean(origin && isAllowedCorsOrigin(origin));

    if (allowOrigin && origin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      if (allowCredentials) {
        c.header("Access-Control-Allow-Credentials", "true");
      }
      c.header(
        "Access-Control-Allow-Headers",
        "Content-Type, X-Studio-Token, Accept"
      );
      c.header(
        "Access-Control-Allow-Methods",
        isExtensionOpenRoute
          ? "GET, POST, OPTIONS"
          : "GET, POST, PUT, PATCH, DELETE, OPTIONS"
      );
    }

    if (c.req.method.toUpperCase() === "OPTIONS") {
      return c.body(null, 204);
    }
    return next();
  });

  app.use("/api/*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return next();
    }
    const providedToken = c.req.header("X-Studio-Token");
    if (
      providedToken &&
      (tokensMatch(providedToken, internalToken) ||
        tokensMatch(providedToken, getOrCreatePairingToken(db)))
    ) {
      return next();
    }
    const secFetchSite = c.req.header("sec-fetch-site")?.toLowerCase();
    if (secFetchSite === "cross-site") {
      return c.json({ error: "Cross-site state-changing request denied" }, 403);
    }
    const origin = c.req.header("origin");
    if (origin && !isAllowedCorsOrigin(origin)) {
      return c.json({ error: "Origin not allowed" }, 403);
    }
    const contentType = c.req.header("content-type")?.toLowerCase().trim() ?? "";
    if (
      contentType &&
      !contentType.startsWith("application/json") &&
      !contentType.startsWith("multipart/form-data")
    ) {
      return c.json(
        { error: "Content-Type must be application/json or multipart/form-data" },
        415
      );
    }
    return next();
  });

  // ------------------------------------------------------------------
  // Health, Status, Setup & Live SSE
  // ------------------------------------------------------------------

  app.get("/api/health", (c) => {
    return c.json({ ok: true, version, port: runtimePort, dataDir });
  });

  app.get("/api/status", (c) => {
    const shops = listShops(db);
    const activeShopId = getActiveShopId(db) ?? shops[0]?.id ?? null;
    const heartbeat = getAgentHeartbeat(db);
    const productsCount = (
      db
        .prepare("SELECT COUNT(*) AS cnt FROM products WHERE trashed_at IS NULL")
        .get() as { cnt: number }
    ).cnt;
    const draftsCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM listing_drafts").get() as {
        cnt: number;
      }
    ).cnt;
    const scenesCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM scene_variants").get() as {
        cnt: number;
      }
    ).cnt;
    const queuedTasksCount = countQueuedTasks();
    const processingTasksCount = countProcessingTasks();

    return c.json({
      ok: true,
      setupCompleted: isSetupCompleted(db),
      activeShopId,
      shops,
      agentConnected: liveBridge.count > 0 || isAgentConnected(db),
      agentListening: liveBridge.count > 0,
      agentListenerCount: liveBridge.count,
      agentListeners: liveBridge.list(),
      lastAgentHeartbeat: heartbeat?.lastSeenAt ?? null,
      agentHeartbeat: heartbeat,
      localToken: getOrCreatePairingToken(db),
      dataDir,
      exportDir: runtime.exportDir,
      repoRoot,
      configPath,
      dataDirSource: getDataDirSource(options.dataDir),
      serverUrl: runtimeServerUrl,
      stats: {
        products: productsCount,
        drafts: draftsCount,
        scenes: scenesCount,
        queuedTasks: queuedTasksCount,
        processingTasks: processingTasksCount,
      },
    });
  });

  app.post("/api/setup/complete", async (c) => {
    const raw = await c.req.text();
    const body = raw.trim() ? setupCompleteSchema.parse(JSON.parse(raw)) : {};
    if (body.shopId) {
      requireShop(db, body.shopId);
      setActiveShopId(db, body.shopId);
    }
    markSetupCompleted(db, true);
    sseBus.broadcast({
      type: "setup.completed",
      shopId: body.shopId ?? getActiveShopId(db),
    });
    return c.json({ ok: true, setupCompleted: true });
  });

  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveDone: (() => void) | null = null;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const finish = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        unsubscribe();
        unsubscribeClose();
        resolveDone?.();
      };

      const sendPayload = (payload: unknown) => {
        if (closed) return;
        void stream.writeSSE({ data: JSON.stringify(payload) }).catch(() => {
          finish();
        });
      };

      const unsubscribe = sseBus.subscribe((event) => {
        sendPayload(event);
      });
      const unsubscribeClose = sseBus.onClose(() => {
        finish();
      });
      const keepAlive = setInterval(() => {
        if (closed) return;
        void stream.write(": keep-alive\n\n").catch(() => {
          finish();
        });
      }, SSE_KEEPALIVE_INTERVAL_MS);
      keepAlive.unref?.();

      stream.onAbort(finish);

      const now = nowIso();
      await stream.writeSSE({
        data: JSON.stringify({ type: "connected", ts: now, timestamp: now }),
      });

      await donePromise;
    });
  });

  app.post("/api/internal/notify", async (c) => {
    const token = c.req.header("X-Studio-Token");
    if (!tokensMatch(token, internalToken)) {
      throw new UnauthorizedError("Invalid or missing X-Studio-Token");
    }
    const body = notifySchema.parse(await c.req.json());
    sseBus.broadcast(body);
    if (body.type === "task.queued") {
      const kind =
        typeof body.payload?.kind === "string" ? body.payload.kind : null;
      liveBridge.notifyTaskQueued({ shopId: body.shopId ?? null, kind });
    }
    return c.json({ ok: true });
  });

  app.post("/api/agent/heartbeat", async (c) => {
    const body = heartbeatSchema.parse(await c.req.json());
    const heartbeat = saveAgentHeartbeat(db, {
      agentName: body.agentName,
      capabilities: body.capabilities,
      version: body.version ?? null,
      note: body.note ?? null,
    });
    sseBus.broadcast({
      type: "agent.heartbeat",
      payload: {
        agentName: heartbeat.agentName,
        capabilities: heartbeat.capabilities ?? [],
      },
    });
    return c.json({ ok: true, heartbeat, agentConnected: true });
  });

  app.post("/api/agent/wait", async (c) => {
    const token = c.req.header("X-Studio-Token");
    if (!tokensMatch(token, internalToken)) {
      throw new UnauthorizedError("Invalid or missing X-Studio-Token");
    }
    const raw = await c.req.text();
    const body = agentWaitSchema.parse(raw.trim() ? JSON.parse(raw) : {});

    saveAgentHeartbeat(db, {
      agentName: body.agentName,
      capabilities: body.capabilities,
      version: body.version ?? null,
      note: "live-bridge",
    });

    const shopId = body.shopId ?? null;
    const kind = body.kind ?? null;
    const tryTakeTask = (): AgentTask | null => {
      if (body.autoClaim) {
        return claimNextTask(db, { shopId, kind });
      }
      return (
        listTasks(db, { shopId, kind, status: "queued", limit: 1 })[0] ?? null
      );
    };

    const result = await liveBridge.waitForTask<AgentTask>({
      agentName: body.agentName,
      capabilities: body.capabilities,
      shopId,
      kind,
      timeoutMs: body.timeoutMs,
      signal: c.req.raw.signal,
      onCheck: tryTakeTask,
      onHeartbeat: () => {
        saveAgentHeartbeat(db, {
          agentName: body.agentName,
          capabilities: body.capabilities,
          version: body.version ?? null,
          note: "live-bridge",
        });
      },
      onStateChange: () => {
        sseBus.broadcast({
          type: "agent.bridge",
          payload: {
            agentListening: liveBridge.count > 0,
            listenerCount: liveBridge.count,
            listeners: liveBridge.list(),
          },
        });
      },
    });

    if (result.status === "task") {
      const task = result.value;
      if (body.autoClaim) {
        sseBus.broadcast({
          type: "task.updated",
          shopId: task.shop_id,
          productId: task.product_id,
          taskId: task.id,
          payload: {
            status: task.status,
            progressPercent: task.progress_percent,
          },
        });
      }
      return c.json({
        status: "task",
        claimed: body.autoClaim,
        task,
        ...buildWaitTaskEnvelope(task),
        queuedRemaining: countQueuedTasks(),
        serverUrl: runtimeServerUrl,
        mode: "http-bridge",
      });
    }

    return c.json({
      status: result.status,
      claimed: false,
      task: null,
      product: null,
      shop: null,
      queuedRemaining: countQueuedTasks(),
      serverUrl: runtimeServerUrl,
      mode: "http-bridge",
    });
  });

  // ------------------------------------------------------------------
  // Storage & Folder Configuration
  // ------------------------------------------------------------------

  app.get("/api/storage/config", (c) => {
    return c.json({
      dataDir: runtime.dataDir,
      exportDir: runtime.exportDir,
      repoRoot,
      configPath,
      dataDirSource: getDataDirSource(options.dataDir),
      inspection: inspectStorageFolder(runtime.dataDir),
    });
  });

  app.post("/api/storage/inspect", async (c) => {
    const body = storageInspectSchema.parse(await c.req.json());
    return c.json({ inspection: inspectStorageFolder(body.path) });
  });

  app.post("/api/storage/pick-folder", async (c) => {
    const raw = await c.req.text();
    const body = raw.trim() ? pickFolderSchema.parse(JSON.parse(raw)) : {};
    const picked = await pickNativeFolder(body.initialPath, c.req.raw.signal);
    return c.json(picked);
  });

  app.post("/api/storage/config", async (c) => {
    const body = storageConfigUpdateSchema.parse(await c.req.json());
    const patch: { dataDir?: string | null; exportDir?: string | null } = {};
    let nextDataDir = runtime.dataDir;

    if (body.exportDir !== undefined) {
      const trimmedExport = body.exportDir?.trim() || "";
      if (trimmedExport) {
        const info = inspectStorageFolder(trimmedExport);
        if (!info.writable) {
          throw new ValidationError(
            info.error || `Export folder is not writable: ${info.path}`
          );
        }
        patch.exportDir = info.path;
      } else {
        patch.exportDir = null;
      }
    }

    if (body.dataDir !== undefined) {
      const trimmedData = body.dataDir?.trim() || "";
      if (!trimmedData) {
        nextDataDir = path.join(repoRoot, "data");
        patch.dataDir = null;
      } else {
        const info = inspectStorageFolder(trimmedData);
        if (!info.writable) {
          throw new ValidationError(
            info.error || `Data folder is not writable: ${info.path}`
          );
        }
        nextDataDir = info.path;
        patch.dataDir = info.path;
      }
    }

    let migrationResult: {
      copiedDb: boolean;
      copiedAssets: boolean;
      removedSource: boolean;
    } | null = null;
    let swapped = false;
    const needsSwap =
      body.dataDir !== undefined &&
      path.resolve(nextDataDir).toLowerCase() !== path.resolve(runtime.dataDir).toLowerCase();

    if (needsSwap) {
      if (!runtime.ownsDb) {
        throw new ValidationError("Cannot hot-swap an externally injected database handle");
      }
      const prevDir = runtime.dataDir;
      let newDb: StudioDb | null = null;
      closeStudioDb(runtime.db);
      try {
        if (body.mode === "copy" || body.mode === "move") {
          migrationResult = migrateDataDir(prevDir, nextDataDir, body.mode, {
            overwrite: body.overwrite,
            deferSourceDelete: true,
          });
        } else {
          fs.mkdirSync(nextDataDir, { recursive: true });
        }
        newDb = openStudioDb({ dataDir: nextDataDir });
        const newStore = createAssetStore(nextDataDir);
        const savedConfig = writeStudioConfig(patch);
        if (body.exportDir !== undefined) {
          runtime.exportDir = savedConfig.exportDir ?? null;
        }
        runtime.dataDir = nextDataDir;
        runtime.db = newDb;
        runtime.assetStore = newStore;
        db = newDb;
        assetStore = newStore;
        dataDir = nextDataDir;
        swapped = true;

        if (body.mode === "move" && migrationResult) {
          try {
            migrationResult.removedSource = removeMigratedDataDirSource(prevDir);
          } catch (cleanupErr) {
            console.warn(
              "[studio-server] Failed to remove source data dir after move:",
              cleanupErr
            );
          }
        }

        try {
          removeServerDiscovery(prevDir);
        } catch {
          // Best-effort cleanup.
        }
        writeServerDiscovery(
          {
            url: runtimeServerUrl,
            port: runtimePort,
            pid: process.pid,
            token: internalToken,
            startedAt: new Date().toISOString(),
          },
          nextDataDir
        );
      } catch (err) {
        if (newDb) {
          try {
            closeStudioDb(newDb);
          } catch {
            // Best-effort cleanup.
          }
        }
        // Re-open the previous DB so the server stays usable if migration or config write fails.
        const fallbackDb = openStudioDb({ dataDir: prevDir });
        const fallbackStore = createAssetStore(prevDir);
        runtime.db = fallbackDb;
        runtime.assetStore = fallbackStore;
        db = fallbackDb;
        assetStore = fallbackStore;
        throw err;
      }
    } else {
      const savedConfig = writeStudioConfig(patch);
      if (body.exportDir !== undefined) {
        runtime.exportDir = savedConfig.exportDir ?? null;
      }
    }

    sseBus.broadcast({
      type: "storage.updated",
      payload: {
        dataDir: runtime.dataDir,
        exportDir: runtime.exportDir,
        swapped,
      },
    });

    return c.json({
      ok: true,
      swapped,
      migration: migrationResult,
      dataDir: runtime.dataDir,
      exportDir: runtime.exportDir,
      repoRoot,
      configPath,
      dataDirSource: getDataDirSource(options.dataDir),
      inspection: inspectStorageFolder(runtime.dataDir),
    });
  });

  // ------------------------------------------------------------------
  // Shops
  // ------------------------------------------------------------------

  app.get("/api/shops", (c) => {
    return c.json({ shops: listShops(db) });
  });

  app.post("/api/shops", async (c) => {
    const body = createShopSchema.parse(await c.req.json());
    const shop = createShop(db, {
      shop_name: body.shop_name,
      tagline: body.tagline,
      niche: body.niche,
      voice: body.voice,
      brand_profile: body.brand_profile,
      seo_rules: body.seo_rules,
      formatting_rules: body.formatting_rules,
      description_structure: body.description_structure,
      banned_language: body.banned_language,
      policy_footer: body.policy_footer,
      require_policy_footer: body.require_policy_footer,
      google_sheets_webhook_url: body.google_sheets_webhook_url,
      scene_design_theme: body.scene_design_theme,
      scene_slots: parseOptionalSceneSlots(body.scene_slots, body.scene_slots_json),
      pricing_markup_multiplier: parseOptionalMarkup(body.pricing_markup_multiplier),
      pricing_rounding: body.pricing_rounding,
      next_item_number: parseOptionalNextItemNumber(body.next_item_number),
      setActive: body.setActive,
    });
    sseBus.broadcast({ type: "shop.updated", shopId: shop.id });
    return c.json({ shop }, 201);
  });

  app.patch("/api/shops/:shopId", async (c) => {
    const shopId = c.req.param("shopId");
    const body = updateShopSchema.parse(await c.req.json());
    const shop = updateShop(db, shopId, {
      shop_name: body.shop_name,
      tagline: body.tagline,
      niche: body.niche,
      voice: body.voice,
      brand_profile: body.brand_profile,
      seo_rules: body.seo_rules,
      formatting_rules: body.formatting_rules,
      description_structure: body.description_structure,
      banned_language: body.banned_language,
      policy_footer: body.policy_footer,
      require_policy_footer: body.require_policy_footer,
      google_sheets_webhook_url: body.google_sheets_webhook_url,
      scene_design_theme: body.scene_design_theme,
      scene_slots: parseOptionalSceneSlots(body.scene_slots, body.scene_slots_json),
      pricing_markup_multiplier: parseOptionalMarkup(body.pricing_markup_multiplier),
      pricing_rounding: body.pricing_rounding,
      next_item_number: parseOptionalNextItemNumber(body.next_item_number),
    });
    sseBus.broadcast({ type: "shop.updated", shopId: shop.id });
    return c.json({ shop });
  });

  app.post("/api/shops/:shopId/activate", (c) => {
    const shopId = c.req.param("shopId");
    const shop = requireShop(db, shopId);
    setActiveShopId(db, shop.id);
    sseBus.broadcast({ type: "shop.updated", shopId: shop.id });
    return c.json({ ok: true, activeShopId: shop.id, shop });
  });

  app.delete("/api/shops/:shopId", (c) => {
    const shopId = c.req.param("shopId");
    const { deleted } = deleteShop(db, shopId, { assetStore });
    if (!deleted) throw new NotFoundError("Shop");
    sseBus.broadcast({ type: "shop.updated", shopId });
    return c.json({ ok: true });
  });

  app.post("/api/shops/:shopId/copy-slots", async (c) => {
    const targetShopId = c.req.param("shopId");
    const body = copySlotsSchema.parse(await c.req.json());
    const shop = copyShopSceneSlots(db, body.sourceShopId, targetShopId);
    sseBus.broadcast({ type: "shop.updated", shopId: shop.id });
    return c.json({ shop });
  });

  app.post("/api/shops/:shopId/slot-template", async (c) => {
    const shopId = c.req.param("shopId");
    requireShop(db, shopId);
    const formData = await c.req.formData();
    const files = await readMultipartFiles(formData);
    const file = files[0];
    if (!file) {
      throw new ValidationError("A template image file is required");
    }
    const slotId = getFormString(formData, "slotId")?.trim() || "slot";
    const buffer = Buffer.from(await file.arrayBuffer());
    const saved = await saveShopSlotTemplate(
      db,
      shopId,
      slotId,
      buffer,
      file.name || `${slotId}.jpg`,
      { assetStore }
    );
    return c.json(saved, 201);
  });

  app.post("/api/shops/:shopId/analyze-theme", async (c) => {
    const shopId = c.req.param("shopId");
    const shop = requireShop(db, shopId);
    const formData = await c.req.formData();
    const files = await readMultipartFiles(formData);
    if (files.length === 0) {
      throw new ValidationError("Upload 1 to 4 inspiration images");
    }
    if (files.length > 4) {
      throw new ValidationError("Please upload at most 4 inspiration images");
    }
    const slotId = getFormString(formData, "slotId")?.trim() || null;
    const prepared = [];
    for (const file of files) {
      prepared.push({
        buffer: Buffer.from(await file.arrayBuffer()),
        name: file.name,
      });
    }
    const saved = await saveShopInspoImages(shopId, prepared, { assetStore });
    const kind: TaskKind = slotId ? "shop.analyze_slot_theme" : "shop.analyze_theme";
    const [task] = enqueueTasks(db, [
      {
        shopId,
        productId: null,
        kind,
        payload: {
          slotId,
          shopName: shop.shop_name,
          imagePaths: saved.absolutePaths,
          localPaths: saved.localPaths,
          publicUrls: saved.publicUrls,
        },
        progressMessage: slotId
          ? `Analyze ${saved.absolutePaths.length} inspo photo(s) for slot ${slotId}.`
          : `Analyze ${saved.absolutePaths.length} inspo photo(s) for shop theme.`,
      },
    ]);
    sseBus.broadcast({
      type: "task.queued",
      shopId,
      taskId: task?.id ?? null,
      payload: { kind },
    });
    liveBridge.notifyTaskQueued({ shopId, kind });
    return c.json(
      {
        ok: true,
        task,
        imagePaths: saved.absolutePaths,
        publicUrls: saved.publicUrls,
      },
      201
    );
  });

  app.post("/api/shops/:shopId/sheets/test", async (c) => {
    const shopId = c.req.param("shopId");
    const shop = requireShop(db, shopId);
    const raw = await c.req.text();
    const body = raw.trim() ? sheetsTestSchema.parse(JSON.parse(raw)) : {};
    const url = body.webhookUrl?.trim() || shop.google_sheets_webhook_url;
    if (!url) {
      throw new ValidationError("No Google Sheets webhook URL configured.");
    }
    const result = await testSheetsWebhook(url);
    return c.json(result);
  });

  app.post("/api/shops/:shopId/sheets/sync", async (c) => {
    const shopId = c.req.param("shopId");
    requireShop(db, shopId);
    const raw = await c.req.text();
    const body = raw.trim() ? sheetsSyncSchema.parse(JSON.parse(raw)) : {};
    const result = await syncShopToGoogleSheets(db, shopId, body.productIds);
    sseBus.broadcast({ type: "product.updated", shopId });
    return c.json(result);
  });

  // ------------------------------------------------------------------
  // Products (static bulk routes registered before :productId)
  // ------------------------------------------------------------------

  app.get("/api/products", (c) => {
    const requestedShopId = c.req.query("shopId")?.trim();
    const shopId = requestedShopId || getActiveShop(db)?.id || null;
    if (!shopId) {
      return c.json({
        products: [],
        counts: { all: 0, draft: 0, approved: 0, published: 0, trashed: 0 },
        nextItemNumber: 1,
      });
    }
    const rawStatus = c.req.query("status")?.trim() || "all";
    const allowedStatuses = new Set([
      "all",
      "draft",
      "approved",
      "published",
      "trashed",
    ]);
    const status = (
      allowedStatuses.has(rawStatus) ? rawStatus : "all"
    ) as "all" | "draft" | "approved" | "published" | "trashed";
    const search = c.req.query("search") ?? null;
    const result = listProducts(db, { shopId, status, search });
    return c.json(result);
  });

  app.post("/api/products", async (c) => {
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const shopId =
        getFormString(formData, "shopId")?.trim() || getActiveShop(db)?.id;
      if (!shopId) {
        throw new ValidationError("shopId is required");
      }
      requireShop(db, shopId);

      const files = await readMultipartFiles(formData);
      const imageInputs: CreateProductImageInput[] = [];
      for (let i = 0; i < files.length; i += 1) {
        const buffer = Buffer.from(await files[i]!.arrayBuffer());
        imageInputs.push({
          role: "main",
          sort_index: i,
          buffer,
        });
      }

      const sizingIndexes = parseSizingIndexes(
        getFormString(formData, "sizingIndexes")
      );
      const rawRefIndex = getFormString(formData, "referenceIndex")?.trim();
      const referenceIndex =
        rawRefIndex !== undefined && rawRefIndex !== ""
          ? Number(rawRefIndex)
          : null;
      const rawSourceKind = getFormString(formData, "sourceKind")?.trim();
      const sourceKind = (
        ["aliexpress", "universal", "manual", "clone"].includes(
          rawSourceKind ?? ""
        )
          ? rawSourceKind
          : undefined
      ) as ProductSourceKind | undefined;

      const rawAutoQueue = getFormString(formData, "autoQueueTask")?.trim();
      const autoQueueTask: boolean | TaskKind =
        rawAutoQueue === "true" || rawAutoQueue === "1"
          ? true
          : rawAutoQueue && rawAutoQueue !== "false" && rawAutoQueue !== "0"
            ? rawAutoQueue
            : false;

      let detail = await createProduct(db, {
        shopId,
        sourceKind,
        sourceUrl: getFormString(formData, "sourceUrl") ?? "",
        title: getFormString(formData, "title") ?? "",
        descriptionText: getFormString(formData, "descriptionText") ?? "",
        notes: getFormString(formData, "notes") ?? "",
        aliexpressPrice: getFormString(formData, "aliexpressPrice") ?? null,
        quotationPrice: getFormString(formData, "quotationPrice") ?? null,
        customListingPrice: getFormString(formData, "customListingPrice") ?? null,
        images: imageInputs,
        autoQueueTask,
        assetStore,
      });

      if (sizingIndexes.length > 0 || (referenceIndex !== null && Number.isInteger(referenceIndex))) {
        const patch: { sizing_image_ids?: string[]; reference_image_id?: string } = {};
        if (sizingIndexes.length > 0) {
          const sizingSet = new Set(sizingIndexes);
          const sizingImageIds = detail.images
            .filter((img) => sizingSet.has(img.sort_index))
            .map((img) => img.id);
          if (sizingImageIds.length > 0) patch.sizing_image_ids = sizingImageIds;
        }
        if (referenceIndex !== null && Number.isInteger(referenceIndex) && referenceIndex >= 0) {
          const refImg = detail.images.find((img) => img.sort_index === referenceIndex);
          if (refImg) patch.reference_image_id = refImg.id;
        }
        if (Object.keys(patch).length > 0) {
          updateProduct(db, detail.product.id, patch);
          detail = getProductDetail(db, detail.product.id, { assetStore })!;
        }
      }

      if (detail.images.length > 0) {
        void buildProductContactSheet(db, detail.product.id, {
          assetStore,
          allowRemoteFetch: false,
        }).catch(() => {});
      }

      sseBus.broadcast({
        type: "product.created",
        shopId: detail.product.shop_id,
        productId: detail.product.id,
      });
      for (const task of detail.tasks) {
        sseBus.broadcast({
          type: "task.queued",
          shopId: task.shop_id,
          productId: task.product_id,
          taskId: task.id,
          payload: { kind: task.kind },
        });
        liveBridge.notifyTaskQueued({ shopId: task.shop_id, kind: task.kind });
      }
      return c.json(
        {
          product: detail.product,
          images: detail.images,
          taskIds: detail.tasks.map((t) => t.id),
        },
        201
      );
    }

    const body = createProductJsonSchema.parse(await c.req.json());
    const shopId = body.shopId?.trim() || getActiveShop(db)?.id;
    if (!shopId) {
      throw new ValidationError("shopId is required");
    }
    requireShop(db, shopId);

    const sizingSortIndexes = new Set<number>(body.sizingIndexes ?? []);
    const images: CreateProductImageInput[] = [];
    for (let i = 0; i < (body.images ?? []).length; i += 1) {
      const img = body.images![i]!;
      const sortIndex = img.sort_index ?? i;
      if (img.isSizing) sizingSortIndexes.add(sortIndex);
      if (img.dataUrl) {
        images.push({
          role: (img.role ?? "main") as ImageRole,
          sort_index: sortIndex,
          variation_name: img.variation_name ?? null,
          buffer: decodeImageDataUrl(img.dataUrl),
        });
      } else {
        const rawUrl = img.remote_url ?? img.url ?? "";
        const normalized = rawUrl ? normalizeImageUrl(rawUrl) : null;
        if (!normalized) continue;
        images.push({
          role: (img.role ?? "main") as ImageRole,
          sort_index: sortIndex,
          variation_name: img.variation_name ?? null,
          remote_url: normalized,
        });
      }
    }

    let detail = await createProduct(db, {
      shopId,
      itemNumber: body.itemNumber,
      sourceKind: body.sourceKind,
      sourceUrl: body.sourceUrl ?? body.source_url ?? "",
      title: body.title ?? "",
      descriptionText: body.descriptionText ?? body.description_text ?? "",
      notes: body.notes ?? "",
      aliexpressPrice: normalizePriceField(
        body.aliexpressPrice ?? body.aliexpress_price
      ),
      quotationPrice: normalizePriceField(
        body.quotationPrice ?? body.quotation_price
      ),
      customListingPrice: normalizePriceField(
        body.customListingPrice ?? body.custom_listing_price
      ),
      sizingImageIds: body.sizingImageIds ?? body.sizing_image_ids,
      images,
      downloadRemoteImages: true,
      autoQueueTask: body.autoQueueTask,
      assetStore,
    });

    if (sizingSortIndexes.size > 0) {
      const pinnedIds = detail.images
        .filter((img) => sizingSortIndexes.has(img.sort_index))
        .map((img) => img.id);
      if (pinnedIds.length > 0) {
        const merged = Array.from(
          new Set([...detail.product.sizing_image_ids, ...pinnedIds])
        );
        updateProduct(db, detail.product.id, { sizing_image_ids: merged });
        detail = getProductDetail(db, detail.product.id, { assetStore })!;
      }
    }

    if (detail.images.length > 0) {
      void buildProductContactSheet(db, detail.product.id, {
        assetStore,
        allowRemoteFetch: false,
      }).catch(() => {});
    }

    sseBus.broadcast({
      type: "product.created",
      shopId: detail.product.shop_id,
      productId: detail.product.id,
    });
    for (const task of detail.tasks) {
      sseBus.broadcast({
        type: "task.queued",
        shopId: task.shop_id,
        productId: task.product_id,
        taskId: task.id,
        payload: { kind: task.kind },
      });
      liveBridge.notifyTaskQueued({ shopId: task.shop_id, kind: task.kind });
    }
    return c.json(
      {
        product: detail.product,
        images: detail.images,
        taskIds: detail.tasks.map((t) => t.id),
      },
      201
    );
  });

  app.post("/api/products/bulk-listed", async (c) => {
    const body = bulkListedSchema.parse(await c.req.json());
    const results = bulkSetListed(db, body.productIds, body.listed);
    sseBus.broadcast({ type: "product.updated" });
    return c.json({ ok: true, updated: results.length, results });
  });

  app.post("/api/products/bulk-trash", async (c) => {
    const body = bulkTrashSchema.parse(await c.req.json());
    const updated = bulkSetTrashed(db, body.productIds, body.trashed);
    sseBus.broadcast({ type: "product.updated" });
    return c.json({ ok: true, updated });
  });

  app.post("/api/products/bulk-delete", async (c) => {
    const body = bulkDeleteSchema.parse(await c.req.json());
    const deleted = bulkDeleteForever(db, body.productIds, { assetStore });
    sseBus.broadcast({ type: "product.deleted" });
    return c.json({ ok: true, deleted });
  });

  app.post("/api/products/bulk-approve", async (c) => {
    const body = bulkApproveSchema.parse(await c.req.json());
    const result = bulkApproveDrafts(db, body.productIds);
    sseBus.broadcast({ type: "draft.approved", payload: result });
    return c.json({ ok: true, ...result });
  });

  app.post("/api/products/reset-built", async (c) => {
    const body = resetBuiltSchema.parse(await c.req.json());
    let targetIds: string[];
    const shopId = body.shopId?.trim() || getActiveShop(db)?.id || null;

    if (body.productIds && body.productIds.length > 0) {
      targetIds = body.productIds;
    } else {
      if (!shopId) {
        throw new ValidationError("shopId or productIds is required");
      }
      requireShop(db, shopId);
      const rows = db
        .prepare(
          `SELECT p.id FROM products p
           WHERE p.shop_id = ? AND p.trashed_at IS NULL
             AND (
               p.status != 'draft'
               OR p.edited_photos_ready = 1
               OR EXISTS (SELECT 1 FROM listing_drafts d WHERE d.product_id = p.id)
               OR EXISTS (SELECT 1 FROM scene_variants v WHERE v.product_id = p.id)
               OR EXISTS (SELECT 1 FROM scene_prompt_packs pp WHERE pp.product_id = p.id)
               OR EXISTS (SELECT 1 FROM agent_tasks t WHERE t.product_id = p.id)
             )`
        )
        .all(shopId) as Array<{ id: string }>;
      targetIds = rows.map((r) => r.id);
    }

    let resetCount = 0;
    for (const id of targetIds) {
      resetBuilt(db, id, { assetStore });
      resetCount += 1;
    }

    sseBus.broadcast({ type: "product.updated", shopId });
    return c.json({ ok: true, resetCount });
  });

  app.get("/api/products/:productId", (c) => {
    const productId = c.req.param("productId");
    const detail = getProductDetail(db, productId, { assetStore });
    if (!detail) throw new NotFoundError("Product");
    return c.json(detail);
  });

  app.patch("/api/products/:productId", async (c) => {
    const productId = c.req.param("productId");
    const body = updateProductSchema.parse(await c.req.json());
    const trashedAt =
      body.trashed !== undefined
        ? body.trashed
          ? nowIso()
          : null
        : body.trashed_at;
    const product = updateProduct(db, productId, {
      title: body.title,
      description_text: body.description_text,
      notes: body.notes,
      source_url: body.source_url,
      aliexpress_price: normalizePriceField(body.aliexpress_price),
      quotation_price: normalizePriceField(body.quotation_price),
      custom_listing_price: normalizePriceField(body.custom_listing_price),
      status: body.status as ProductStatus | undefined,
      reference_image_id: body.reference_image_id,
      sizing_image_ids: parseOptionalStringArray(
        body.sizing_image_ids,
        body.sizing_image_ids_json
      ),
      edited_photos_ready:
        body.edited_photos_ready !== undefined
          ? Boolean(body.edited_photos_ready)
          : undefined,
      trashed_at: trashedAt,
    });
    sseBus.broadcast({
      type: "product.updated",
      shopId: product.shop_id,
      productId: product.id,
    });
    return c.json({ product });
  });

  app.delete("/api/products/:productId", (c) => {
    const productId = c.req.param("productId");
    const { deleted } = deleteProductForever(db, productId, { assetStore });
    if (!deleted) throw new NotFoundError("Product");
    sseBus.broadcast({ type: "product.deleted", productId });
    return c.json({ ok: true });
  });

  app.post("/api/products/:productId/clone-to-shop", async (c) => {
    const productId = c.req.param("productId");
    const body = cloneToShopSchema.parse(await c.req.json());
    const cloned = cloneProductToShop(db, productId, body.targetShopId, {
      assetStore,
    });
    sseBus.broadcast({
      type: "product.created",
      shopId: cloned.product.shop_id,
      productId: cloned.product.id,
    });
    return c.json({ product: cloned.product, images: cloned.images }, 201);
  });

  app.post("/api/products/:productId/contact-sheet", async (c) => {
    const productId = c.req.param("productId");
    const sheet = await buildProductContactSheet(db, productId, {
      assetStore,
      allowRemoteFetch: true,
    });
    sseBus.broadcast({ type: "product.updated", productId });
    return c.json({
      localPath: sheet.localPath,
      absolutePath: sheet.absolutePath,
      publicUrl: sheet.publicUrl,
      tilesCount: sheet.tilesCount,
      width: sheet.width,
      height: sheet.height,
      manifest: sheet.manifest,
      sizingImages: sheet.sizingImages,
    });
  });

  app.post("/api/export/listing-data", async (c) => {
    const body = exportListingDataSchema.parse(await c.req.json());
    const rows = buildExportRows(db, body.productIds);
    return c.json({ rows });
  });

  app.post("/api/export/save-to-disk", async (c) => {
    const body = saveExportToDiskSchema.parse(await c.req.json());
    const targetDir = body.exportDir?.trim()
      ? path.resolve(body.exportDir.trim())
      : runtime.exportDir;
    if (!targetDir) {
      throw new ValidationError(
        "No Direct Export Folder configured. Set one in Agent & Storage first."
      );
    }
    const info = inspectStorageFolder(targetDir);
    if (!info.writable) {
      throw new ValidationError(
        info.error || `Export folder is not writable: ${info.path}`
      );
    }
    const rows = buildExportRows(db, body.productIds);
    if (rows.length === 0) {
      throw new ValidationError("No matching products to export.");
    }

    const mode = rows.length === 1 ? "single" : "batch";
    const shopSlug = safeFileSlug(rows[0]?.shopName || "etsy-shop");
    const result = await buildListingExportZip(rows, {
      mode,
      shopName: rows[0]?.shopName,
      fetchBytes: async (storagePath: string) => {
        const prefix = "/api/assets/";
        const idx = storagePath.indexOf(prefix);
        if (idx === 0) {
          const rel = decodeURIComponent(storagePath.slice(prefix.length));
          return assetStore.readAsset(rel);
        }
        throw new ValidationError(`Unsupported asset path: ${storagePath}`);
      },
      writeXlsx: writeListingXlsx,
    });

    const shopFolder = path.join(targetDir, shopSlug);
    fs.mkdirSync(shopFolder, { recursive: true });
    let savedPath = shopFolder;
    let fileCount = 0;

    if (body.format === "zip" || body.format === "both") {
      const zipPath = path.join(shopFolder, result.fileName);
      fs.writeFileSync(zipPath, result.bytes);
      savedPath = zipPath;
      fileCount += 1;
    }

    if (body.format === "folder" || body.format === "both") {
      const folderName =
        mode === "single"
          ? rows[0]!.folderName
          : `${shopSlug}-batch-${new Date().toISOString().slice(0, 10)}`;
      const extractRoot = path.join(shopFolder, folderName);
      fs.mkdirSync(extractRoot, { recursive: true });
      const zip = await JSZip.loadAsync(result.bytes);
      for (const [entryName, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const safeRel = entryName.replace(/\\/g, "/");
        if (safeRel.includes("..") || safeRel.startsWith("/")) continue;
        const dest = path.resolve(extractRoot, safeRel);
        if (!isInsideDir(extractRoot, dest)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const content = await entry.async("nodebuffer");
        fs.writeFileSync(dest, content);
        fileCount += 1;
      }
      if (body.format === "folder") savedPath = extractRoot;
    }

    return c.json({
      ok: true,
      savedPath,
      fileName: result.fileName,
      fileCount,
      productCount: result.productCount,
      photoCount: result.photoCount,
      notes: result.notes,
    });
  });

  // ------------------------------------------------------------------
  // Drafts
  // ------------------------------------------------------------------

  app.post("/api/products/:productId/drafts", async (c) => {
    const productId = c.req.param("productId");
    const body = createDraftSchema.parse(await c.req.json());
    const result = saveDraft(db, {
      productId,
      title: body.title,
      description: body.description,
      tags: body.tags,
      category: body.category,
      evidence: body.evidence as ListingEvidenceV1[] | undefined,
      evidenceCount: body.evidenceCount,
      createdBy: body.createdBy ?? body.created_by,
      reviewStatus: body.reviewStatus,
    });
    sseBus.broadcast({
      type: "draft.updated",
      productId,
      payload: { draftId: result.draft.id },
    });
    return c.json(result, 201);
  });

  app.patch("/api/products/:productId/drafts/:draftId", async (c) => {
    const productId = c.req.param("productId");
    const draftId = c.req.param("draftId");
    const existing = getDraft(db, draftId);
    if (!existing || existing.product_id !== productId) {
      throw new NotFoundError("Draft");
    }
    const body = updateDraftSchema.parse(await c.req.json());
    const result = updateDraft(db, draftId, {
      title: body.title,
      description: body.description,
      tags: body.tags,
      category: body.category,
      evidence: body.evidence as ListingEvidenceV1[] | undefined,
      evidenceCount: body.evidenceCount,
      reviewStatus: body.reviewStatus,
    });
    sseBus.broadcast({
      type: "draft.updated",
      productId,
      payload: { draftId },
    });
    return c.json(result);
  });

  app.post("/api/products/:productId/drafts/:draftId/approve", (c) => {
    const productId = c.req.param("productId");
    const draftId = c.req.param("draftId");
    const existing = getDraft(db, draftId);
    if (!existing || existing.product_id !== productId) {
      throw new NotFoundError("Draft");
    }
    const result = approveDraft(db, draftId);
    const detail = getProductDetail(db, productId, { assetStore });
    sseBus.broadcast({
      type: "draft.approved",
      shopId: detail?.product.shop_id ?? null,
      productId,
      payload: { draftId, productStatus: result.productStatus },
    });
    return c.json({
      draft: result.draft,
      productStatus: result.productStatus,
      product: detail?.product,
    });
  });

  // ------------------------------------------------------------------
  // Scenes & Prompt Pack (static subpaths before :variantId)
  // ------------------------------------------------------------------

  app.post("/api/products/:productId/scenes/upload", async (c) => {
    const productId = c.req.param("productId");
    const formData = await c.req.formData();
    const files = await readMultipartFiles(formData);
    if (files.length === 0) {
      throw new ValidationError("At least one scene image file is required");
    }
    const presetKey =
      getFormString(formData, "presetKey") ??
      getFormString(formData, "preset_key") ??
      null;
    const altText =
      getFormString(formData, "altText") ??
      getFormString(formData, "alt_text") ??
      null;
    const prompt = getFormString(formData, "prompt") ?? "";

    const variants = [];
    for (const file of files) {
      const buffer = Buffer.from(await file.arrayBuffer());
      const variant = await saveSceneVariant(db, {
        productId,
        buffer,
        presetKey,
        provider: "upload",
        prompt,
        approved: true,
        altText,
        assetStore,
      });
      variants.push(variant);
    }

    sseBus.broadcast({ type: "scene.updated", productId });
    return c.json({ variants, variant: variants[0] ?? null }, 201);
  });

  app.put("/api/products/:productId/scenes/order", async (c) => {
    const productId = c.req.param("productId");
    const body = reorderScenesSchema.parse(await c.req.json());
    const variants = reorderScenes(db, productId, body.orderedIds);
    sseBus.broadcast({ type: "scene.updated", productId });
    return c.json({ ok: true, variants });
  });

  app.get("/api/products/:productId/scenes/download", async (c) => {
    const productId = c.req.param("productId");
    const detail = getProductDetail(db, productId, { assetStore });
    if (!detail) throw new NotFoundError("Product");

    const ordered = orderGalleryPhotos(detail.variants);
    const items = ordered.length > 0 ? ordered : detail.variants;
    if (items.length === 0) {
      throw new NotFoundError("Scenes");
    }

    const zip = new JSZip();
    items.forEach((variant, index) => {
      if (!assetStore.assetExists(variant.local_path)) return;
      const bytes = assetStore.readAsset(variant.local_path);
      const ext = extFromAssetPath(variant.local_path);
      const position = index + 1;
      const label =
        variant.preset_key ?? (position === 1 ? "main" : `photo-${position}`);
      zip.file(galleryFileName(position, label, ext), bytes);
    });

    const zipBuffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
    });
    const slug = safeFileSlug(
      detail.latestDraft?.title || detail.product.title || detail.product.id
    );
    const filename = `${String(detail.product.item_number).padStart(3, "0")}-${slug}-scenes.zip`;

    return new Response(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  app.patch("/api/products/:productId/scenes/:variantId", async (c) => {
    const productId = c.req.param("productId");
    const variantId = c.req.param("variantId");
    const existing = getSceneVariant(db, variantId);
    if (!existing || existing.product_id !== productId) {
      throw new NotFoundError("Scene variant");
    }
    const body = updateSceneSchema.parse(await c.req.json());
    const variant = updateSceneVariant(db, variantId, body);
    sseBus.broadcast({ type: "scene.updated", productId });
    return c.json({ variant });
  });

  app.delete("/api/products/:productId/scenes/:variantId", (c) => {
    const productId = c.req.param("productId");
    const variantId = c.req.param("variantId");
    const existing = getSceneVariant(db, variantId);
    if (!existing || existing.product_id !== productId) {
      throw new NotFoundError("Scene variant");
    }
    deleteSceneVariant(db, variantId, { assetStore });
    sseBus.broadcast({ type: "scene.updated", productId });
    return c.json({ ok: true });
  });

  app.put("/api/products/:productId/prompt-pack", async (c) => {
    const productId = c.req.param("productId");
    const body = promptPackSchema.parse(await c.req.json());
    const promptPack = savePromptPack(db, {
      productId,
      mode: body.mode,
      flowReferenceImageId:
        body.flowReferenceImageId ?? body.flow_reference_image_id ?? null,
      prompts: body.prompts,
    });
    sseBus.broadcast({ type: "scene.updated", productId });
    return c.json({ promptPack });
  });

  app.get("/api/products/:productId/flow-manifest", (c) => {
    const productId = c.req.param("productId");
    const rawSlots = c.req.query("slots") ?? "";
    const slots = rawSlots
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const manifest = buildFlowManifest(
      db,
      assetStore,
      productId,
      slots.length > 0 ? slots : undefined
    );
    return c.json(manifest);
  });

  app.get("/api/worker/status", (c) => {
    return c.json(cliWorkerService.getStatus());
  });

  app.post("/api/worker/config", async (c) => {
    const providerEnum = z.enum([
      "agy",
      "claude",
      "codex",
      "gemini",
      "opencode",
      "gemini_api",
      "openai_compatible",
      "anthropic_api",
    ]);
    const body = z
      .object({
        enabled: z.boolean().optional(),
        mode: z.union([z.enum(["auto", "mcp_only"]), providerEnum]).optional(),
        speedProfile: z.enum(["fast", "balanced", "thorough"]).optional(),
        imageScanMode: z
          .enum(["adaptive", "adaptive_plus_detail", "full_zoom"])
          .optional(),
        fallbackOrder: z.array(providerEnum).optional(),
        cliModels: z.record(z.string()).optional(),
        directApi: z
          .object({
            geminiApiKey: z.string().optional(),
            geminiModel: z.string().optional(),
            clearGeminiApiKey: z.boolean().optional(),
            anthropicApiKey: z.string().optional(),
            anthropicModel: z.string().optional(),
            clearAnthropicApiKey: z.boolean().optional(),
            openaiBaseUrl: z.string().optional(),
            openaiApiKey: z.string().optional(),
            openaiModel: z.string().optional(),
            clearOpenaiApiKey: z.boolean().optional(),
          })
          .optional(),
      })
      .parse(await c.req.json());
    const status = cliWorkerService.updateConfig(body);
    return c.json({ ok: true, ...status });
  });

  app.post("/api/worker/test", async (c) => {
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const providerId =
      typeof raw.providerId === "string" && raw.providerId.trim()
        ? raw.providerId.trim()
        : undefined;
    const result = await cliWorkerService.testProvider(
      providerId as Parameters<typeof cliWorkerService.testProvider>[0]
    );
    return c.json(result);
  });

  app.get("/api/flow/status", (c) => {
    return c.json(flowService.getStatus());
  });

  app.post("/api/flow/browser", async (c) => {
    const body = z
      .object({ browser: z.enum(["auto", "brave", "chrome", "edge"]) })
      .parse(await c.req.json());
    const status = flowService.setBrowserPreference(body.browser);
    return c.json({ ok: true, ...status });
  });

  app.post("/api/flow/login", (c) => {
    flowService.launchLogin();
    return c.json({ ok: true, ...flowService.getStatus() });
  });

  app.post("/api/flow/verify", async (c) => {
    const status = await flowService.verifyAuth();
    return c.json({ ok: true, ...status });
  });

  app.post("/api/flow/clear-limit", (c) => {
    const status = flowService.clearRateLimit();
    return c.json({ ok: true, ...status });
  });

  app.post("/api/flow/run", async (c) => {
    const body = flowRunSchema.parse(await c.req.json());
    const firstDetail = getProductDetail(db, body.productIds[0]!, { assetStore });
    if (!firstDetail) throw new NotFoundError("Product");
    const shopId = body.shopId?.trim() || firstDetail.product.shop_id;
    requireShop(db, shopId);

    const tasks = enqueueTasks(
      db,
      body.productIds.map((pid) => ({
        shopId,
        productId: pid,
        kind: "scene.flow" as TaskKind,
        payload: {
          engine: "google_flow",
          serverManaged: true,
          onlyMissingSlots: Boolean(body.onlyMissingSlots),
          flowConfig: body.flowConfig ?? null,
        },
      }))
    );

    sseBus.broadcast({
      type: "task.queued",
      shopId,
      taskId: tasks[0]?.id ?? null,
      payload: { count: tasks.length, kind: "scene.flow" },
    });

    try {
      void Promise.resolve(
        flowService.runFlowTasks({
          tasks,
          flowConfig: body.flowConfig as FlowConfigInput | undefined,
          onlyMissingSlots: Boolean(body.onlyMissingSlots),
          serverUrl: runtimeServerUrl,
        })
      ).catch((err) => {
        console.error("[studio-server] flowService.runFlowTasks failed:", err);
      });
    } catch (err) {
      console.error("[studio-server] flowService.runFlowTasks failed:", err);
    }

    return c.json({ ok: true, tasks, started: true }, 202);
  });

  app.get("/api/products/:productId/flow-bundle", async (c) => {
    const productId = c.req.param("productId");
    const detail = getProductDetail(db, productId, { assetStore });
    if (!detail) throw new NotFoundError("Product");

    const manifest = buildFlowManifest(db, assetStore, productId);
    const zip = new JSZip();

    for (const ref of manifest.refFiles) {
      if (fs.existsSync(ref.absPath)) {
        zip.file(ref.name, fs.readFileSync(ref.absPath));
      }
    }

    const slotTemplates: Array<{ slotLabel: string; filename: string }> = [];
    for (const tpl of manifest.templateFiles) {
      if (fs.existsSync(tpl.absPath)) {
        zip.file(tpl.filename, fs.readFileSync(tpl.absPath));
        slotTemplates.push({ slotLabel: tpl.slotLabel, filename: tpl.filename });
      }
    }

    const packPromptsObj =
      detail.promptPack?.prompts &&
      typeof detail.promptPack.prompts === "object" &&
      !Array.isArray(detail.promptPack.prompts)
        ? (detail.promptPack.prompts as Record<string, unknown>)
        : null;
    const analysis =
      (packPromptsObj?.analysis as Record<string, unknown> | null | undefined) ?? null;
    const brief = buildFlowAgentBrief({
      productTitle: manifest.title,
      analysis: analysis as Parameters<typeof buildFlowAgentBrief>[0]["analysis"],
      prompts: manifest.prompts,
      slotTemplates,
    });

    zip.file("00-all-in-one-prompt.txt", brief.allInOnePrompt);
    zip.file("01-agent-instructions.txt", brief.agentInstructions);
    zip.file("02-agent-batch-prompt.txt", brief.batchPrompt);
    zip.file("03-veo-video-prompt.txt", brief.videoPrompt);
    zip.file(
      "README-FLOW-AGENT.txt",
      [
        "Google Flow Agent Mode — 1-Paste Batch Guide",
        "============================================",
        "",
        "1. Open Google Flow: https://flow.google.com/ and create/open a project.",
        "2. Upload 00-reference-main and all 01..07-reference-angle images as Ingredients and attach them to the prompt box.",
        "3. Paste 00-all-in-one-prompt.txt (combines 01-agent-instructions.txt + 02-agent-batch-prompt.txt) to generate all standalone scenes in one pass.",
        "4. (Optional) Use your best generated Hero image as First Frame with 03-veo-video-prompt.txt to render a 5s Etsy listing video.",
        "",
      ].join("\n")
    );
    zip.file(
      "prompt-pack.json",
      JSON.stringify(
        {
          productId: manifest.productId,
          itemNumber: manifest.itemNumber,
          title: manifest.title,
          brief,
          prompts: manifest.prompts,
          slotTemplates,
        },
        null,
        2
      )
    );

    const zipBuffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
    });
    const slug = safeFileSlug(manifest.title);
    const filename = `${String(manifest.itemNumber).padStart(3, "0")}-${slug}-flow-bundle.zip`;

    return new Response(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  });

  // ------------------------------------------------------------------
  // Agent Task Queue
  // ------------------------------------------------------------------

  app.get("/api/tasks", (c) => {
    const shopId = c.req.query("shopId")?.trim() || null;
    const rawStatus = c.req.query("status")?.trim() || null;
    const allowedStatuses = new Set([
      "queued",
      "processing",
      "completed",
      "failed",
      "cancelled",
    ]);
    const status =
      rawStatus && allowedStatuses.has(rawStatus)
        ? (rawStatus as TaskStatus)
        : null;
    return c.json({ tasks: listTasks(db, { shopId, status }) });
  });

  app.post("/api/tasks", async (c) => {
    const body = enqueueTasksSchema.parse(await c.req.json());
    requireShop(db, body.shopId);

    const productIds =
      body.productIds && body.productIds.length > 0
        ? body.productIds
        : [body.productId ?? null];
    const tasks = enqueueTasks(
      db,
      productIds.map((pid) => ({
        shopId: body.shopId,
        productId: pid,
        kind: body.kind as TaskKind,
        payload: body.payload,
        progressMessage: body.progressMessage,
      }))
    );

    const payloadObj = (body.payload ?? {}) as Record<string, unknown>;
    const skipLocal =
      Boolean(payloadObj.skipLocalWorker) || Boolean(payloadObj.serverManaged);
    const autoHandled =
      !skipLocal &&
      tasks.length > 0 &&
      tasks.every((t) => Boolean(t.product_id)) &&
      cliWorkerService.canAutoHandle(body.kind as TaskKind);

    sseBus.broadcast({
      type: "task.queued",
      shopId: body.shopId,
      taskId: tasks[0]?.id ?? null,
      payload: { count: tasks.length, kind: body.kind, localWorker: autoHandled },
    });
    if (autoHandled) {
      void cliWorkerService.runTasks(tasks, runtimeServerUrl).catch((err) => {
        console.error("[studio-server] cliWorkerService.runTasks failed:", err);
      });
    } else {
      liveBridge.notifyTaskQueued({ shopId: body.shopId, kind: body.kind });
    }
    return c.json({ tasks, queued: tasks.length, localWorker: autoHandled }, 201);
  });

  app.post("/api/tasks/cancel-all", async (c) => {
    const raw = await c.req.text();
    const body = raw.trim() ? cancelTasksSchema.parse(JSON.parse(raw)) : {};
    const cancelled = cancelAllQueuedTasks(db, body.shopId ?? null);
    sseBus.broadcast({
      type: "task.updated",
      shopId: body.shopId ?? null,
      payload: { cancelled },
    });
    return c.json({ ok: true, cancelled });
  });

  app.delete("/api/tasks/history", (c) => {
    const shopId = c.req.query("shopId")?.trim() || null;
    const deleted = clearTaskHistory(db, shopId);
    sseBus.broadcast({
      type: "task.updated",
      shopId,
      payload: { deleted },
    });
    return c.json({ ok: true, deleted });
  });

  app.get("/api/tasks/:taskId", (c) => {
    const taskId = c.req.param("taskId");
    const task = getTask(db, taskId);
    if (!task) throw new NotFoundError("Task");
    return c.json({ task });
  });

  app.post("/api/tasks/:taskId/cancel", (c) => {
    const taskId = c.req.param("taskId");
    cliWorkerService.cancelTask(taskId);
    flowService.cancelTask(taskId);
    const task = updateTask(db, taskId, {
      status: "cancelled",
      progressMessage: "Cancelled by user.",
      stageEvent: {
        stage: "cancelled",
        status: "warn",
        note: "Cancelled by user.",
      },
    });
    sseBus.broadcast({
      type: "task.updated",
      shopId: task.shop_id,
      productId: task.product_id,
      taskId: task.id,
      payload: { status: task.status },
    });
    return c.json({ task });
  });

  app.post("/api/tasks/:taskId/retry", (c) => {
    const taskId = c.req.param("taskId");
    const task = retryTask(db, taskId);
    const autoHandled =
      Boolean(task.product_id) && cliWorkerService.canAutoHandle(task.kind);
    sseBus.broadcast({
      type: "task.queued",
      shopId: task.shop_id,
      productId: task.product_id,
      taskId: task.id,
      payload: { kind: task.kind, retriedFrom: taskId, localWorker: autoHandled },
    });
    if (autoHandled) {
      void cliWorkerService.runTasks([task], runtimeServerUrl).catch((err) => {
        console.error("[studio-server] cliWorkerService.runTasks retry failed:", err);
      });
    } else {
      liveBridge.notifyTaskQueued({ shopId: task.shop_id, kind: task.kind });
    }
    return c.json({ task, localWorker: autoHandled }, 201);
  });

  // ------------------------------------------------------------------
  // Standalone Metadata Scrubber
  // ------------------------------------------------------------------

  app.post("/api/scrubber/scrub", async (c) => {
    const formData = await c.req.formData();
    const files = await readMultipartFiles(formData);
    if (files.length === 0) {
      throw new ValidationError("At least one image file is required");
    }

    const rawFormat = (getFormString(formData, "output_format") ?? "keep")
      .trim()
      .toLowerCase();
    const outputFormat: "keep" | "jpeg" | "png" | "webp" =
      rawFormat === "jpeg" || rawFormat === "jpg"
        ? "jpeg"
        : rawFormat === "png"
          ? "png"
          : rawFormat === "webp"
            ? "webp"
            : "keep";

    const results = [];
    for (const file of files) {
      const rawBuffer = Buffer.from(await file.arrayBuffer());
      const sniffed = sniffImageType(rawBuffer);
      if (sniffed === "image/heic") {
        throw new ValidationError(HEIC_UPLOAD_MESSAGE);
      }
      if (!sniffed) {
        throw new ValidationError(
          "Unsupported image format. Use JPEG, PNG, WebP, AVIF, or GIF."
        );
      }

      const { sanitized_buffer, audit } = await sanitizeImageBuffer(rawBuffer, {
        format: outputFormat,
      });
      const removedCount = audit.markers.filter((m) => m.status !== "none").length;
      const originalName = file.name || "image.jpg";

      results.push({
        originalName,
        cleanName: cleanFileName(originalName, audit.output_format),
        mimeType: mimeTypeForFormat(audit.output_format),
        cleanBase64: sanitized_buffer.toString("base64"),
        beforeBytes: rawBuffer.length,
        afterBytes: sanitized_buffer.length,
        removedCount,
        audit: {
          ...audit,
          before_bytes: audit.before_size_bytes,
          after_bytes: audit.after_size_bytes,
          removed_count: removedCount,
          remaining_chunks: [] as string[],
          clean: audit.clean_verified,
        },
      });
    }

    return c.json({ results });
  });

  // ------------------------------------------------------------------
  // Local Asset Serving (strict path traversal guard)
  // ------------------------------------------------------------------

  app.get("/api/assets/*", (c) => {
    const rawPathname = extractRawPathname(c.req.raw.url);
    const prefix = "/api/assets/";
    const idx = rawPathname.indexOf(prefix);
    if (idx !== 0) {
      return c.json({ error: "Invalid asset path" }, 400);
    }
    const rawRel = rawPathname.slice(prefix.length);
    if (!rawRel) {
      return c.json({ error: "Asset path is required" }, 400);
    }
    if (rawRel.toLowerCase().includes("%2e%2e") || rawRel.toLowerCase().includes("%5c")) {
      return c.json({ error: "Invalid asset path" }, 400);
    }

    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      return c.json({ error: "Malformed asset path encoding" }, 400);
    }

    if (
      decodedRel.includes("\0") ||
      decodedRel.includes("\\") ||
      decodedRel.startsWith("/") ||
      /^[a-zA-Z]:/.test(decodedRel) ||
      decodedRel.split("/").some((seg) => seg === ".." || seg === ".")
    ) {
      return c.json({ error: "Invalid asset path" }, 400);
    }

    // Also validates symlink escape via core resolveSafePath.
    assetStore.resolvePath(decodedRel);
    if (!assetStore.assetExists(decodedRel)) {
      return c.json({ error: "Asset not found" }, 404);
    }

    const bytes = assetStore.readAsset(decodedRel);
    const ext = path.extname(decodedRel).toLowerCase();
    const contentType = ASSET_CONTENT_TYPES[ext] ?? "application/octet-stream";

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  // ------------------------------------------------------------------
  // Chrome Extension Pairing & Ingest
  // ------------------------------------------------------------------

  app.get("/api/extension/session", (c) => {
    const activeShop = getActiveShop(db);
    const shopProfiles = listShops(db);
    return c.json({
      authenticated: true,
      localMode: true,
      localToken: getOrCreatePairingToken(db),
      workspace: { id: "local", name: "Local Studio" },
      activeShop,
      shopProfiles,
    });
  });

  app.post("/api/extension/ingest", async (c) => {
    const pairingToken = getOrCreatePairingToken(db);
    const providedToken = c.req.header("X-Studio-Token");
    if (!tokensMatch(providedToken, pairingToken)) {
      throw new UnauthorizedError("Invalid or missing X-Studio-Token");
    }

    const body = extensionIngestSchema.parse(await c.req.json());
    const targetShopId = body.shopId?.trim() || getActiveShop(db)?.id;
    if (!targetShopId) {
      throw new ValidationError("No active shop configured. Complete setup first.");
    }
    requireShop(db, targetShopId);

    const seenUrls = new Set<string>();
    const sizingSortIndexes = new Set<number>();
    const preparedInputs: CreateProductImageInput[] = [];
    let mainCount = 0;
    let descCount = 0;
    let varCount = 0;
    let nextSortIndex = 0;

    for (const img of body.images) {
      const sortIndex = nextSortIndex++;
      const role: ImageRole = img.role ?? "main";
      if (img.dataUrl) {
        const buffer = decodeImageDataUrl(img.dataUrl);
        if (img.isSizing) sizingSortIndexes.add(sortIndex);
        preparedInputs.push({
          role,
          sort_index: sortIndex,
          variation_name: img.variation_name ?? null,
          buffer,
        });
        if (role === "description") descCount += 1;
        else if (role === "variation") varCount += 1;
        else mainCount += 1;
        continue;
      }

      const rawUrl = img.url?.trim() ?? "";
      const normalized = rawUrl ? normalizeImageUrl(rawUrl) : null;
      if (!normalized || seenUrls.has(normalized)) continue;
      seenUrls.add(normalized);
      if (img.isSizing) sizingSortIndexes.add(sortIndex);
      preparedInputs.push({
        role,
        sort_index: sortIndex,
        variation_name: img.variation_name ?? null,
        remote_url: normalized,
      });
      if (role === "description") descCount += 1;
      else if (role === "variation") varCount += 1;
      else mainCount += 1;
    }

    for (const variant of body.variants) {
      const sortIndex = nextSortIndex++;
      if (variant.dataUrl) {
        const buffer = decodeImageDataUrl(variant.dataUrl);
        preparedInputs.push({
          role: "variation",
          sort_index: sortIndex,
          variation_name: variant.name?.trim() || null,
          buffer,
        });
        varCount += 1;
        continue;
      }
      const rawUrl = variant.url?.trim() ?? "";
      const normalized = rawUrl ? normalizeImageUrl(rawUrl) : null;
      if (!normalized || seenUrls.has(normalized)) continue;
      seenUrls.add(normalized);
      preparedInputs.push({
        role: "variation",
        sort_index: sortIndex,
        variation_name: variant.name?.trim() || null,
        remote_url: normalized,
      });
      varCount += 1;
    }

    const priceStr = normalizePriceField(body.price) ?? null;

    let detail = await createProduct(db, {
      shopId: targetShopId,
      sourceUrl: body.sourceUrl,
      title: body.title,
      descriptionText: body.descriptionText,
      notes: body.notes,
      aliexpressPrice: priceStr,
      quotationPrice: priceStr,
      images: preparedInputs,
      downloadRemoteImages: true,
      autoQueueTask: false,
      assetStore,
    });

    if (sizingSortIndexes.size > 0) {
      const sizingImageIds = detail.images
        .filter((img) => sizingSortIndexes.has(img.sort_index))
        .map((img) => img.id);
      if (sizingImageIds.length > 0) {
        updateProduct(db, detail.product.id, {
          sizing_image_ids: sizingImageIds,
        });
        detail = getProductDetail(db, detail.product.id, { assetStore })!;
      }
    }

    if (detail.images.length > 0) {
      void buildProductContactSheet(db, detail.product.id, {
        assetStore,
        allowRemoteFetch: false,
      }).catch(() => {});
    }

    let taskIds: string[] = [];
    if (body.autoQueueTask) {
      const kind: TaskKind =
        typeof body.autoQueueTask === "string"
          ? body.autoQueueTask
          : "copywriting.create";
      const tasks = enqueueTasks(db, [
        {
          shopId: targetShopId,
          productId: detail.product.id,
          kind,
          payload: { source: "extension" },
        },
      ]);
      taskIds = tasks.map((t) => t.id);
      sseBus.broadcast({
        type: "task.queued",
        shopId: targetShopId,
        productId: detail.product.id,
        taskId: taskIds[0] ?? null,
      });
      liveBridge.notifyTaskQueued({ shopId: targetShopId, kind });
    }

    sseBus.broadcast({
      type: "product.created",
      shopId: targetShopId,
      productId: detail.product.id,
    });

    return c.json(
      {
        ok: true,
        product: detail.product,
        images: detail.images,
        taskIds,
        itemNumber: detail.product.item_number,
        imageCounts: {
          main: mainCount,
          variation: varCount,
          description: descCount,
        },
      },
      201
    );
  });

  // Unknown API route fallback
  app.all("/api/*", (c) => {
    return c.json({ error: "API route not found" }, 404);
  });

  // ------------------------------------------------------------------
  // Static Web App & SPA Fallback
  // ------------------------------------------------------------------

  app.get("*", (c) => {
    if (!fs.existsSync(webDistDir)) {
      return c.json(
        { error: "Frontend build not found", webDistDir },
        404
      );
    }

    const rawPath = extractRawPathname(c.req.raw.url);
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      return c.json({ error: "Malformed URL path" }, 400);
    }

    if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
      return c.json({ error: "Invalid path" }, 400);
    }

    const normalized = path.posix.normalize(decodedPath);
    const relative = normalized === "/" ? "index.html" : normalized.replace(/^\/+/, "");
    const candidate = path.resolve(webDistDir, relative);

    if (!isInsideDir(webDistDir, candidate)) {
      return c.json({ error: "Invalid path" }, 400);
    }

    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const isImmutable = relative.startsWith("assets/");
      const bytes = fs.readFileSync(candidate);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": isImmutable
            ? "public, max-age=31536000, immutable"
            : ext === ".html"
              ? "no-cache"
              : "public, max-age=3600",
        },
      });
    }

    // Do not fall back to index.html for missing hashed assets or explicit file extensions.
    const ext = path.extname(relative).toLowerCase();
    if (relative.startsWith("assets/") || (ext && ext !== ".html")) {
      return c.json({ error: "Not found" }, 404);
    }

    const indexPath = path.join(webDistDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      return c.json({ error: "Frontend index.html not found" }, 404);
    }
    const html = fs.readFileSync(indexPath);
    return new Response(new Uint8Array(html), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });

  const close = () => {
    clearInterval(watchdogTimer);
    cliWorkerService.close();
    flowService.close();
    if (ownsLiveBridge) liveBridge.close();
    if (ownsSseBus) sseBus.close();
    if (runtime.ownsDb) closeStudioDb(runtime.db);
  };

  return {
    app,
    get db() {
      return runtime.db;
    },
    get assetStore() {
      return runtime.assetStore;
    },
    sseBus,
    liveBridge,
    internalToken,
    get dataDir() {
      return runtime.dataDir;
    },
    get port() {
      return runtimePort;
    },
    setBoundAddress,
    close,
  };
}
