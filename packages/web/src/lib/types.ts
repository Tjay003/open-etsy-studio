import type {
  ListingEvidenceV1,
  ListingExportRow,
  ListingQualityReport,
  PricingRounding,
  SceneSlotConfig,
  SiblingOverlapWarning,
  TaskStageEvent,
} from "@open-etsy-studio/core/browser";

export interface ShopRecord {
  id: string;
  shop_name: string;
  tagline?: string;
  niche: string;
  voice: string;
  brand_profile: string;
  seo_rules: string;
  formatting_rules: string;
  description_structure: string;
  banned_language: string;
  policy_footer: string;
  require_policy_footer?: boolean;
  google_sheets_webhook_url?: string;
  scene_design_theme: string;
  scene_slots_json?: string;
  scene_slots?: SceneSlotConfig[];
  pricing_markup_multiplier: number | null;
  pricing_rounding: PricingRounding;
  next_item_number?: number;
  created_at: string;
  updated_at: string;
}

export interface StudioStats {
  products: number;
  drafts: number;
  scenes: number;
  queuedTasks: number;
  processingTasks?: number;
}

export interface AgentListenerInfo {
  id: string;
  agentName: string;
  capabilities: string[];
  connectedAt: string;
  shopId?: string | null;
  kind?: string | null;
}

export interface AgentHeartbeatInfo {
  agentName: string;
  capabilities?: string[];
  version?: string | null;
  lastSeenAt: string;
  note?: string | null;
}

export interface StorageInspection {
  path: string;
  exists: boolean;
  isDirectory: boolean;
  writable: boolean;
  hasStudioDb: boolean;
  hasAssetsDir: boolean;
  assetFileCount: number;
  error?: string;
}

export interface StorageConfigInfo {
  dataDir: string;
  exportDir: string | null;
  repoRoot: string;
  configPath: string;
  dataDirSource: "flag" | "env" | "config" | "default";
  inspection: StorageInspection;
}

export interface StudioStatus {
  ok: boolean;
  setupCompleted: boolean;
  activeShopId: string | null;
  shops: ShopRecord[];
  agentConnected: boolean;
  agentListening?: boolean;
  agentListenerCount?: number;
  agentListeners?: AgentListenerInfo[];
  lastAgentHeartbeat: string | null;
  agentHeartbeat?: AgentHeartbeatInfo | null;
  localToken: string;
  dataDir: string;
  exportDir?: string | null;
  repoRoot?: string;
  configPath?: string;
  dataDirSource?: "flag" | "env" | "config" | "default";
  serverUrl: string;
  stats: StudioStats;
}

export interface StudioEventPayload {
  type: string;
  shopId?: string;
  productId?: string;
  taskId?: string;
  message?: string;
  payload?: Record<string, unknown>;
  ts: string;
  timestamp?: string;
}

export type ProductStatus = "draft" | "approved" | "published" | string;
export type ProductFilterStatus = "all" | "draft" | "approved" | "published" | "needs_flow" | "trashed";

export interface DraftRecord {
  id: string;
  product_id: string;
  version: number;
  title: string;
  description: string;
  tags_json?: string;
  tags?: string[];
  category: string;
  review_status: "needs_review" | "approved" | "rejected" | string;
  quality_score: number | null;
  quality_report_json?: string | null;
  quality_report?: ListingQualityReport | null;
  evidence?: ListingEvidenceV1[];
  created_by?: string;
  created_at: string;
  updated_at: string;
}

export interface ScrubAuditMarker {
  name: string;
  detail: string;
  before: string;
  status: "danger" | "warning" | "none" | string;
  after: string;
}

export interface ScrubAudit {
  input_format?: string;
  output_format?: string;
  before_bytes?: number;
  after_bytes?: number;
  before_metadata_bytes?: number;
  removed_count?: number;
  detected_chunks?: string[];
  remaining_chunks?: string[];
  markers?: ScrubAuditMarker[];
  clean?: boolean;
  [key: string]: unknown;
}

export interface ProductImageRecord {
  id: string;
  product_id: string;
  role: "main" | "description" | "variation" | string;
  sort_index: number;
  local_path: string | null;
  url?: string | null;
  public_url?: string | null;
  remote_url: string | null;
  variation_name: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  created_at: string;
}

export interface SceneVariantRecord {
  id: string;
  product_id: string;
  preset_key: string | null;
  provider: string | null;
  prompt: string | null;
  local_path: string | null;
  url?: string | null;
  public_url?: string | null;
  approved: boolean;
  position: number | null;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  forensics_json?: string | null;
  forensics?: ScrubAudit | null;
  created_at: string;
}

export interface PromptPackSlot {
  slotId?: string;
  label?: string;
  presetKey?: string;
  prompt: string;
  negativePrompt?: string;
}

export interface PromptPackRecord {
  id: string;
  product_id: string;
  mode: string;
  flow_reference_image_id: string | null;
  prompts_json?: string;
  prompts?: PromptPackSlot[] | Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export type AgentTaskKind =
  | "copywriting.create"
  | "copywriting.tweak"
  | "scene.generate"
  | "scene.flow"
  | "scene.prompts"
  | "listing.audit"
  | "listing.full"
  | string;

export interface GoogleFlowConfig {
  model: string;
  aspectRatio: string;
  outputs: number;
  resolution: string;
  thinkingLevel: string;
}

export const DEFAULT_GOOGLE_FLOW_CONFIG: GoogleFlowConfig = {
  model: "Nano Banana 3",
  aspectRatio: "1:1",
  outputs: 2,
  resolution: "1k",
  thinkingLevel: "Medium",
};

export type AgentTaskStatus =
  | "queued"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled"
  | string;

export type FlowBrowserId = "brave" | "chrome" | "edge";
export type FlowBrowserPreference = "auto" | FlowBrowserId;

export interface FlowBrowserOption {
  id: FlowBrowserId;
  name: string;
  path: string | null;
  installed: boolean;
  isSystemDefault: boolean;
}

export interface FlowStatusInfo {
  browserFound: boolean;
  browserId?: FlowBrowserId | null;
  browserName: string | null;
  browserPreference?: FlowBrowserPreference;
  systemDefaultBrowserId?: FlowBrowserId | null;
  availableBrowsers?: FlowBrowserOption[];
  profileDir: string;
  profileInitialized: boolean;
  cookiesFound?: boolean;
  signedIn?: boolean;
  verifiedAt?: string | null;
  lastLoginError?: string | null;
  rateLimited?: boolean;
  rateLimitMessage?: string | null;
  rateLimitedAt?: string | null;
  loginInProgress: boolean;
  activeTaskIds: string[];
}

export type CliProviderId = "agy" | "claude" | "codex" | "gemini" | "opencode";
export type DirectApiProviderId = "gemini_api" | "openai_compatible" | "anthropic_api";
export type AiProviderId = CliProviderId | DirectApiProviderId;
export type WorkerMode = "auto" | AiProviderId | "mcp_only";
export type WorkerSpeedProfile = "fast" | "balanced" | "thorough";
export type ImageScanMode = "adaptive" | "adaptive_plus_detail" | "full_zoom";

export interface WorkerProviderOption {
  id: AiProviderId;
  name: string;
  tier: "cli" | "api";
  available: boolean;
  detail: string;
  defaultModel: string;
  binaryPath?: string | null;
}

export interface WorkerStatusInfo {
  available: boolean;
  enabled: boolean;
  provider: AiProviderId | null;
  binaryPath: string | null;
  model: string | null;
  availableProviders: AiProviderId[];
  activeTaskIds: string[];
  config: {
    enabled: boolean;
    mode: WorkerMode;
    speedProfile: WorkerSpeedProfile;
    imageScanMode: ImageScanMode;
    fallbackOrder: AiProviderId[];
    cliModels: Partial<Record<CliProviderId, string>>;
    directApi: {
      hasGeminiApiKey: boolean;
      geminiModel: string;
      hasAnthropicApiKey: boolean;
      anthropicModel: string;
      openaiBaseUrl: string;
      hasOpenaiApiKey: boolean;
      openaiModel: string;
    };
  };
  providers: WorkerProviderOption[];
}

export interface WorkerConfigPatch {
  enabled?: boolean;
  mode?: WorkerMode;
  speedProfile?: WorkerSpeedProfile;
  imageScanMode?: ImageScanMode;
  fallbackOrder?: AiProviderId[];
  cliModels?: Partial<Record<CliProviderId, string>>;
  directApi?: {
    geminiApiKey?: string;
    geminiModel?: string;
    clearGeminiApiKey?: boolean;
    anthropicApiKey?: string;
    anthropicModel?: string;
    clearAnthropicApiKey?: boolean;
    openaiBaseUrl?: string;
    openaiApiKey?: string;
    openaiModel?: string;
    clearOpenaiApiKey?: boolean;
  };
}

export interface WorkerTestResult {
  ok: boolean;
  providerId: AiProviderId;
  latencyMs: number;
  message: string;
}

export interface AgentTaskRecord {
  id: string;
  shop_id: string;
  product_id: string | null;
  kind: AgentTaskKind;
  status: AgentTaskStatus;
  progress_percent: number;
  progress_message: string | null;
  payload_json?: string | null;
  result_json?: string | null;
  stage_log?: TaskStageEvent[];
  stage_log_json?: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface ProductListItem {
  id: string;
  shop_id: string;
  item_number: number;
  source_kind: string | null;
  source_url: string | null;
  source_key: string | null;
  title: string;
  description_text: string | null;
  notes: string | null;
  aliexpress_price: string | null;
  quotation_price: string | null;
  custom_listing_price: string | null;
  status: ProductStatus;
  trashed_at: string | null;
  reference_image_id: string | null;
  sizing_image_ids_json?: string | null;
  sizing_image_ids?: string[];
  edited_photos_ready?: boolean | number;
  origin_product_id: string | null;
  last_synced_at?: string | null;
  created_at: string;
  updated_at: string;
  imageCounts?: {
    total?: number;
    main?: number;
    description?: number;
    variation?: number;
  };
  sceneCount?: number;
  expectedSceneCount?: number;
  missingSceneCount?: number;
  missingSlotIds?: string[];
  hasPromptPack?: boolean;
  latestDraft?: DraftRecord | null;
  latestTask?: AgentTaskRecord | null;
  hasApprovedDraft?: boolean;
  siblingShopNames?: string[];
  thumbnailUrl?: string | null;
}

export interface ProductCounts {
  all: number;
  draft: number;
  approved: number;
  published: number;
  trashed: number;
}

export interface ProductListResponse {
  products: ProductListItem[];
  counts: ProductCounts;
  nextItemNumber: number;
}

export interface ProductDetailResponse {
  product: ProductListItem;
  images: ProductImageRecord[];
  drafts: DraftRecord[];
  variants: SceneVariantRecord[];
  promptPack: PromptPackRecord | null;
  tasks: AgentTaskRecord[];
  siblingOverlap: SiblingOverlapWarning | null;
  qualityReport: ListingQualityReport | null;
}

export interface ContactSheetResponse {
  localPath: string;
  publicUrl: string;
  tilesCount: number;
  width: number;
  height: number;
  sizingImages: Array<{ id: string; publicUrl?: string; localPath?: string | null }>;
}

export interface ScrubberResultItem {
  originalName: string;
  cleanName: string;
  mimeType: string;
  cleanBase64: string;
  beforeBytes: number;
  afterBytes: number;
  removedCount: number;
  audit: ScrubAudit;
}

export type { ListingEvidenceV1, ListingExportRow, TaskStageEvent };

export function parseTags(draft: DraftRecord | null | undefined): string[] {
  if (!draft) return [];
  if (Array.isArray(draft.tags)) return draft.tags.map((t) => String(t));
  if (draft.tags_json) {
    try {
      const parsed = JSON.parse(draft.tags_json);
      return Array.isArray(parsed) ? parsed.map((t) => String(t)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseSceneSlots(shop: ShopRecord | null | undefined): SceneSlotConfig[] {
  if (!shop) return [];
  if (Array.isArray(shop.scene_slots)) return shop.scene_slots;
  if (shop.scene_slots_json) {
    try {
      const parsed = JSON.parse(shop.scene_slots_json);
      return Array.isArray(parsed) ? (parsed as SceneSlotConfig[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseSizingIds(product: ProductListItem | null | undefined): string[] {
  if (!product) return [];
  if (Array.isArray(product.sizing_image_ids)) return product.sizing_image_ids;
  if (product.sizing_image_ids_json) {
    try {
      const parsed = JSON.parse(product.sizing_image_ids_json);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function extractPromptSlots(raw: unknown): PromptPackSlot[] {
  if (Array.isArray(raw)) {
    return raw.map((item, idx) => {
      if (typeof item === "string") return { slotId: `slot-${idx + 1}`, label: `Scene ${idx + 1}`, prompt: item };
      const obj = (item ?? {}) as Record<string, unknown>;
      return {
        slotId: typeof obj.slotId === "string" ? obj.slotId : typeof obj.id === "string" ? obj.id : `slot-${idx + 1}`,
        label: typeof obj.label === "string" ? obj.label : typeof obj.preset_key === "string" ? obj.preset_key : `Scene ${idx + 1}`,
        presetKey: typeof obj.presetKey === "string" ? obj.presetKey : typeof obj.preset_key === "string" ? obj.preset_key : undefined,
        prompt: typeof obj.prompt === "string" ? obj.prompt : JSON.stringify(obj),
        negativePrompt: typeof obj.negativePrompt === "string" ? obj.negativePrompt : undefined,
      };
    });
  }
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.prompts)) return extractPromptSlots(record.prompts);
    if (Array.isArray(record.scenes)) return extractPromptSlots(record.scenes);
    if (Array.isArray(record.slots)) return extractPromptSlots(record.slots);
    const entries = Object.entries(record).filter(([, v]) => typeof v === "string" || (v && typeof v === "object"));
    return entries.map(([key, value], idx) => {
      if (typeof value === "string") return { slotId: key, label: key, prompt: value };
      const obj = value as Record<string, unknown>;
      return {
        slotId: key,
        label: typeof obj.label === "string" ? obj.label : key || `Scene ${idx + 1}`,
        presetKey: typeof obj.presetKey === "string" ? obj.presetKey : key,
        prompt: typeof obj.prompt === "string" ? obj.prompt : JSON.stringify(obj),
      };
    });
  }
  return [];
}

export function parsePromptPackSlots(pack: PromptPackRecord | null | undefined): PromptPackSlot[] {
  if (!pack) return [];
  if (pack.prompts !== undefined) return extractPromptSlots(pack.prompts);
  if (pack.prompts_json) {
    try {
      return extractPromptSlots(JSON.parse(pack.prompts_json));
    } catch {
      return [];
    }
  }
  return [];
}

export function parseQualityReport(draft: DraftRecord | null | undefined): ListingQualityReport | null {
  if (!draft) return null;
  if (draft.quality_report) return draft.quality_report;
  if (draft.quality_report_json) {
    try {
      return JSON.parse(draft.quality_report_json) as ListingQualityReport;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveAssetUrl(input: {
  url?: string | null;
  public_url?: string | null;
  local_path?: string | null;
  remote_url?: string | null;
}): string {
  if (input.url) return input.url;
  if (input.public_url) return input.public_url;
  if (input.local_path) {
    const clean = input.local_path.replace(/^\/+/, "");
    return `/api/assets/${clean}`;
  }
  if (input.remote_url) return input.remote_url;
  return "/placeholder.svg";
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
