import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  buildFlowAgentBrief,
  claimTask,
  getProductDetail,
  getSetting,
  getTask,
  NotFoundError,
  resolveEffectiveSceneSlots,
  setSetting,
  updateTask,
  type AgentTask,
  type AssetStore,
  type ScenePromptAnalysis,
  type StudioDb,
} from "@open-etsy-studio/core";
import type { StudioSseBus } from "./sse.js";

export type FlowBrowserId = "brave" | "chrome" | "edge";
export type FlowBrowserPreference = "auto" | FlowBrowserId;

export interface FlowBrowserOption {
  id: FlowBrowserId;
  name: string;
  path: string | null;
  installed: boolean;
  isSystemDefault: boolean;
}

const FLOW_BROWSER_SETTING_KEY = "flow_browser_preference";
const AUTH_STATE_FILENAME = "oes-flow-auth.json";

export interface FlowConfigInput {
  model?: string;
  ratio?: string;
  outputs?: number;
  resolution?: string;
  thinking?: string;
  concurrency?: number;
  timeoutSec?: number;
  browser?: string;
}

export interface FlowManifestRefFile {
  name: string;
  role: "main" | "extra";
  absPath: string;
}

export interface FlowManifestTemplateFile {
  slotId: string;
  slotLabel: string;
  filename: string;
  absPath: string;
}

export interface FlowManifestPromptItem {
  id: string;
  label: string;
  prompt: string;
}

export interface FlowManifest {
  productId: string;
  itemNumber: number;
  title: string;
  refFiles: FlowManifestRefFile[];
  templateFiles: FlowManifestTemplateFile[];
  prompts: FlowManifestPromptItem[];
  existingSlotKeys: string[];
  missingSlotIds: string[];
  targetSlotIds: string[];
  allInOnePrompt: string;
  missingSlotsPrompt: string;
  videoPrompt: string;
}

export interface FlowStatusInfo {
  browserFound: boolean;
  browserId: FlowBrowserId | null;
  browserName: string | null;
  browserPath: string | null;
  browserPreference: FlowBrowserPreference;
  systemDefaultBrowserId: FlowBrowserId | null;
  availableBrowsers: FlowBrowserOption[];
  profileDir: string;
  profileInitialized: boolean;
  cookiesFound: boolean;
  signedIn: boolean;
  verifiedAt: string | null;
  lastLoginError: string | null;
  rateLimited: boolean;
  rateLimitMessage: string | null;
  rateLimitedAt: string | null;
  loginInProgress: boolean;
  activeTaskIds: string[];
}

export interface FlowServiceOptions {
  db: StudioDb;
  assetStore: AssetStore;
  dataDir: string;
  sseBus: StudioSseBus;
  repoRoot: string;
  runnerScriptPath?: string;
}

export interface RunFlowTasksInput {
  tasks: AgentTask[];
  flowConfig?: FlowConfigInput;
  onlyMissingSlots?: boolean;
  serverUrl: string;
  waitForPrompts?: boolean;
}

export interface FlowService {
  getStatus(): FlowStatusInfo;
  setBrowserPreference(pref: FlowBrowserPreference): FlowStatusInfo;
  launchLogin(): { ok: boolean; alreadyRunning: boolean; status: FlowStatusInfo };
  verifyAuth(): Promise<FlowStatusInfo>;
  clearRateLimit(): FlowStatusInfo;
  runFlowTasks(input: RunFlowTasksInput): {
    started: boolean;
    taskIds: string[];
    pid?: number;
  };
  cancelTask(taskId: string): boolean;
  close(): void;
}

interface FlowRunnerItemResult {
  productId: string;
  taskId: string | null;
  projectUrl: string | null;
  capturedCount: number;
  expectedCount: number;
  importedCount: number;
  allCleanVerified: boolean;
  missingSlots: string[];
  durationSec: number;
  status: string;
  error: string | null;
  rateLimited?: boolean;
  rateLimitReason?: string | null;
}

interface FlowRunnerResultPayload {
  ok: boolean;
  status: string;
  results?: FlowRunnerItemResult[];
  error?: string;
  rateLimitReason?: string | null;
}

interface ActiveFlowBatch {
  child: ChildProcess;
  taskIds: Set<string>;
  cancelledIds: Set<string>;
}

function extFromAssetPath(relPath: string): string {
  const ext = path.extname(relPath).replace(/^\./, "").toLowerCase();
  if (ext === "jpeg") return "jpg";
  if (ext === "jpg" || ext === "png" || ext === "webp") return ext;
  return "jpg";
}

function safeFileSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "item";
}

let cachedSystemDefault: { id: FlowBrowserId | null; expiresAt: number } | null = null;

function detectSystemDefaultBrowserId(): FlowBrowserId | null {
  const now = Date.now();
  if (cachedSystemDefault && now < cachedSystemDefault.expiresAt) {
    return cachedSystemDefault.id;
  }

  let detected: FlowBrowserId | null = null;
  if (process.platform === "win32") {
    try {
      const output = execFileSync(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
          "/v",
          "ProgId",
        ],
        { encoding: "utf8", timeout: 1500, windowsHide: true }
      );
      const lower = output.toLowerCase();
      if (lower.includes("brave")) detected = "brave";
      else if (lower.includes("chrome")) detected = "chrome";
      else if (lower.includes("edge")) detected = "edge";
    } catch {
      detected = null;
    }
  }

  cachedSystemDefault = { id: detected, expiresAt: now + 30_000 };
  return detected;
}

function getBrowserSearchPaths(id: FlowBrowserId): string[] {
  const localAppData = process.env.LOCALAPPDATA || "";
  if (process.platform === "win32") {
    if (id === "brave") {
      return [
        "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
        "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
        ...(localAppData
          ? [path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")]
          : []),
      ];
    }
    if (id === "chrome") {
      return [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        ...(localAppData
          ? [path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")]
          : []),
      ];
    }
    return [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ];
  }
  if (process.platform === "darwin") {
    if (id === "brave") return ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"];
    if (id === "chrome") return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    return ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
  }
  if (id === "brave") return ["/usr/bin/brave-browser"];
  if (id === "chrome") return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return ["/usr/bin/microsoft-edge"];
}

const BROWSER_LABELS: Record<FlowBrowserId, string> = {
  brave: "Brave",
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
};

function listBrowserOptions(systemDefaultId: FlowBrowserId | null): FlowBrowserOption[] {
  const ids: FlowBrowserId[] = ["brave", "chrome", "edge"];
  return ids.map((id) => {
    const foundPath = getBrowserSearchPaths(id).find((p) => fs.existsSync(p)) ?? null;
    return {
      id,
      name: BROWSER_LABELS[id],
      path: foundPath,
      installed: Boolean(foundPath),
      isSystemDefault: id === systemDefaultId,
    };
  });
}

function resolveProfileDir(dataDir: string, browserId: FlowBrowserId | null): string {
  if (browserId === "brave") return path.join(dataDir, "flow-brave-profile");
  if (browserId === "edge") return path.join(dataDir, "flow-edge-profile");
  return path.join(dataDir, "flow-chrome-profile");
}

function parseBrowserPreference(raw: string | null): FlowBrowserPreference {
  if (raw === "brave" || raw === "chrome" || raw === "edge" || raw === "auto") {
    return raw;
  }
  return "auto";
}

function resolveActiveBrowser(
  preference: FlowBrowserPreference,
  options: FlowBrowserOption[],
  systemDefaultId: FlowBrowserId | null
): FlowBrowserOption | null {
  if (preference !== "auto") {
    const chosen = options.find((b) => b.id === preference && b.installed);
    if (chosen) return chosen;
  }
  if (systemDefaultId) {
    const sys = options.find((b) => b.id === systemDefaultId && b.installed);
    if (sys) return sys;
  }
  const fallbackOrder: FlowBrowserId[] = ["chrome", "brave", "edge"];
  for (const id of fallbackOrder) {
    const found = options.find((b) => b.id === id && b.installed);
    if (found) return found;
  }
  return null;
}

function readAuthState(profileDir: string): {
  verified?: boolean;
  reason?: string | null;
  checkedAt?: string | null;
} | null {
  try {
    const filePath = path.join(profileDir, AUTH_STATE_FILENAME);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return parsed && typeof parsed === "object"
      ? {
          verified: parsed.verified === true,
          reason: typeof parsed.reason === "string" ? parsed.reason : null,
          checkedAt: typeof parsed.checkedAt === "string" ? parsed.checkedAt : null,
        }
      : null;
  } catch {
    return null;
  }
}

function writeAuthState(
  profileDir: string,
  state: { verified: boolean; reason: string | null }
): void {
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(
      path.join(profileDir, AUTH_STATE_FILENAME),
      JSON.stringify({ ...state, checkedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
  } catch {
    // Ignore auth-state write failures.
  }
}

function checkProfileCookies(profileDir: string): {
  profileInitialized: boolean;
  cookiesFound: boolean;
  signedIn: boolean;
  verifiedAt: string | null;
  lastLoginError: string | null;
} {
  if (!fs.existsSync(profileDir)) {
    return {
      profileInitialized: false,
      cookiesFound: false,
      signedIn: false,
      verifiedAt: null,
      lastLoginError: null,
    };
  }
  const cookiesNetwork = path.join(profileDir, "Default", "Network", "Cookies");
  const cookiesLegacy = path.join(profileDir, "Default", "Cookies");
  const cookiesFound =
    fs.existsSync(cookiesNetwork) || fs.existsSync(cookiesLegacy);
  const authState = readAuthState(profileDir);
  const signedIn = Boolean(cookiesFound && authState?.verified === true);
  return {
    profileInitialized: true,
    cookiesFound,
    signedIn,
    verifiedAt: signedIn ? authState?.checkedAt ?? null : null,
    lastLoginError: authState?.verified === false ? authState.reason ?? null : null,
  };
}

/**
 * Local helper computing enabled scene slot IDs not yet covered by approved variants.
 * Variants with explicit preset_key cover matching slots; approved variants with null/empty
 * preset_key cover remaining slots positionally.
 */
function computeMissingSlotIdsLocal(
  enabledSlotIds: readonly string[],
  variants: ReadonlyArray<{ approved: boolean; preset_key?: string | null }>
): string[] {
  const enabledSet = new Set(enabledSlotIds);
  const covered = new Set<string>();
  let positionalApprovedCount = 0;

  for (const variant of variants) {
    if (!variant.approved) continue;
    const key = variant.preset_key?.trim() || "";
    if (key && enabledSet.has(key)) {
      covered.add(key);
    } else if (!key) {
      positionalApprovedCount += 1;
    }
  }

  const remaining = enabledSlotIds.filter((id) => !covered.has(id));
  if (positionalApprovedCount <= 0) return remaining;
  return remaining.slice(positionalApprovedCount);
}

export const FLOW_MAX_SECONDARY_REFS = 7;

interface ParsedPromptEntry extends FlowManifestPromptItem {
  referenceImageId?: string | null;
  tileNumber?: number | null;
}

function parsePromptPackList(rawPrompts: unknown): ParsedPromptEntry[] {
  const promptList: ParsedPromptEntry[] = [];
  const pushEntry = (entry: unknown, idx: number) => {
    const obj = (entry ?? {}) as Record<string, unknown>;
    const rawTile = obj.tileNumber;
    const tileNumber =
      typeof rawTile === "number" && Number.isInteger(rawTile) && rawTile >= 1
        ? rawTile
        : null;
    const rawRefId =
      typeof obj.referenceImageId === "string" && obj.referenceImageId.trim()
        ? obj.referenceImageId.trim()
        : null;
    promptList.push({
      id:
        typeof obj.slotId === "string"
          ? obj.slotId
          : typeof obj.id === "string"
            ? obj.id
            : `slot-${idx + 1}`,
      label: typeof obj.label === "string" ? obj.label : `Scene ${idx + 1}`,
      prompt: typeof obj.prompt === "string" ? obj.prompt : JSON.stringify(obj),
      referenceImageId: rawRefId,
      tileNumber,
    });
  };

  if (Array.isArray(rawPrompts)) {
    rawPrompts.forEach(pushEntry);
  } else if (rawPrompts && typeof rawPrompts === "object") {
    const rec = rawPrompts as Record<string, unknown>;
    const arr = Array.isArray(rec.prompts)
      ? rec.prompts
      : Array.isArray(rec.scenes)
        ? rec.scenes
        : Array.isArray(rec.slots)
          ? rec.slots
          : null;
    if (arr) {
      arr.forEach(pushEntry);
    }
  }
  return promptList;
}

export function buildFlowManifest(
  db: StudioDb,
  assetStore: AssetStore,
  productId: string,
  onlySlotIds?: string[]
): FlowManifest {
  const detail = getProductDetail(db, productId, { assetStore });
  if (!detail) throw new NotFoundError("Product");

  const productTitle = detail.latestDraft?.title || detail.product.title;
  const packPromptsObj =
    detail.promptPack?.prompts &&
    typeof detail.promptPack.prompts === "object" &&
    !Array.isArray(detail.promptPack.prompts)
      ? (detail.promptPack.prompts as Record<string, unknown>)
      : null;
  const parsedPrompts = parsePromptPackList(detail.promptPack?.prompts);
  const analysis =
    (packPromptsObj?.analysis as ScenePromptAnalysis | null | undefined) ?? null;

  // Build usable image lists (non-sizing clean angles prioritized ahead of sizing charts)
  const usableImages = detail.images.filter(
    (img) => Boolean(img.local_path) && assetStore.assetExists(img.local_path!)
  );
  const imagesById = new Map(usableImages.map((img) => [img.id, img]));
  const sizingIds = new Set(
    Array.isArray(detail.product.sizing_image_ids)
      ? detail.product.sizing_image_ids
      : []
  );
  const cleanImages = usableImages.filter((img) => !sizingIds.has(img.id));
  const orderedImages = [...cleanImages, ...usableImages.filter((img) => sizingIds.has(img.id))];

  const resolvePromptRefId = (entry: ParsedPromptEntry): string | null => {
    if (entry.referenceImageId && imagesById.has(entry.referenceImageId)) {
      return entry.referenceImageId;
    }
    if (entry.tileNumber && entry.tileNumber >= 1 && entry.tileNumber <= detail.images.length) {
      const candidate = detail.images[entry.tileNumber - 1];
      if (candidate && imagesById.has(candidate.id)) {
        return candidate.id;
      }
    }
    return null;
  };

  const flowRefIdCandidate = (() => {
    const rawPackRef = detail.promptPack?.flow_reference_image_id;
    if (typeof rawPackRef === "string" && imagesById.has(rawPackRef)) return rawPackRef;
    const rawPackTile = packPromptsObj?.flowTileNumber;
    if (typeof rawPackTile === "number" && Number.isInteger(rawPackTile) && rawPackTile >= 1 && rawPackTile <= detail.images.length) {
      const candidate = detail.images[rawPackTile - 1];
      if (candidate && imagesById.has(candidate.id)) return candidate.id;
    }
    return null;
  })();

  const primaryImage =
    (flowRefIdCandidate ? imagesById.get(flowRefIdCandidate) : null) ??
    (detail.product.reference_image_id ? imagesById.get(detail.product.reference_image_id) : null) ??
    orderedImages[0] ??
    null;

  const refFiles: FlowManifestRefFile[] = [];
  const chosenRefIds = new Set<string>();
  if (primaryImage?.local_path) {
    const ext = extFromAssetPath(primaryImage.local_path);
    refFiles.push({
      name: `00-reference-main.${ext}`,
      role: "main",
      absPath: assetStore.resolvePath(primaryImage.local_path),
    });
    chosenRefIds.add(primaryImage.id);
  }

  // Secondary refs: prioritize distinct promptPack picks first, then top up from non-sizing images
  // (only falling back to sizing images if fewer than 2 total refs exist).
  const secondaryImages: typeof usableImages = [];
  for (const entry of parsedPrompts) {
    if (secondaryImages.length >= FLOW_MAX_SECONDARY_REFS) break;
    const pickedId = resolvePromptRefId(entry);
    if (!pickedId || chosenRefIds.has(pickedId)) continue;
    const img = imagesById.get(pickedId);
    if (!img) continue;
    chosenRefIds.add(pickedId);
    secondaryImages.push(img);
  }

  for (const img of cleanImages) {
    if (secondaryImages.length >= FLOW_MAX_SECONDARY_REFS) break;
    if (chosenRefIds.has(img.id)) continue;
    chosenRefIds.add(img.id);
    secondaryImages.push(img);
  }

  if (refFiles.length + secondaryImages.length < 2) {
    for (const img of usableImages) {
      if (secondaryImages.length >= FLOW_MAX_SECONDARY_REFS) break;
      if (chosenRefIds.has(img.id)) continue;
      chosenRefIds.add(img.id);
      secondaryImages.push(img);
    }
  }

  secondaryImages.forEach((img, idx) => {
    if (!img.local_path) return;
    const ext = extFromAssetPath(img.local_path);
    refFiles.push({
      name: `${String(idx + 1).padStart(2, "0")}-reference-angle.${ext}`,
      role: "extra",
      absPath: assetStore.resolvePath(img.local_path),
    });
  });

  const shopSlots = resolveEffectiveSceneSlots(detail.shop.scene_slots);
  const templateFiles: FlowManifestTemplateFile[] = [];
  for (const slot of shopSlots) {
    if (slot.templateImageKey && assetStore.assetExists(slot.templateImageKey)) {
      const ext = extFromAssetPath(slot.templateImageKey);
      const safeBase = safeFileSlug(slot.templateImageName || slot.id);
      const filename = `templates/${slot.id}-${safeBase}.${ext}`;
      templateFiles.push({
        slotId: slot.id,
        slotLabel: slot.label,
        filename,
        absPath: assetStore.resolvePath(slot.templateImageKey),
      });
    }
  }

  let promptList: FlowManifestPromptItem[] = parsedPrompts.map(({ id, label, prompt }) => ({
    id,
    label,
    prompt,
  }));
  if (promptList.length === 0) {
    promptList = shopSlots.map((slot) => ({
      id: slot.id,
      label: slot.label,
      prompt:
        slot.prompt.trim() ||
        detail.shop.scene_design_theme.trim() ||
        `Clean editorial Etsy listing photo: ${slot.label}.`,
    }));
  }

  const approvedVariants = detail.variants.filter((v) => v.approved);
  const existingSlotKeys = approvedVariants
    .map((v) => v.preset_key?.trim() || "")
    .filter((k) => k.length > 0);

  const enabledSlotIds = shopSlots.map((s) => s.id);
  const missingSlotIds = computeMissingSlotIdsLocal(
    enabledSlotIds,
    detail.variants
  );

  const normalizedOnly = (onlySlotIds ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const targetSlotIds =
    normalizedOnly.length > 0 ? normalizedOnly : missingSlotIds;

  const slotTemplates = templateFiles.map((t) => ({
    slotLabel: t.slotLabel,
    filename: t.filename,
  }));

  const brief = buildFlowAgentBrief({
    productTitle,
    analysis,
    prompts: promptList,
    slotTemplates,
  });

  let missingSlotsPrompt = "";
  if (targetSlotIds.length > 0) {
    const targetSet = new Set(targetSlotIds);
    let targetPrompts = promptList.filter((p) => targetSet.has(p.id));
    if (targetPrompts.length === 0) {
      targetPrompts = shopSlots
        .filter((s) => targetSet.has(s.id))
        .map((s) => ({
          id: s.id,
          label: s.label,
          prompt:
            s.prompt.trim() ||
            detail.shop.scene_design_theme.trim() ||
            `Clean editorial Etsy listing photo: ${s.label}.`,
        }));
    }
    if (targetPrompts.length > 0) {
      const targetTemplates = templateFiles
        .filter((t) => targetSet.has(t.slotId))
        .map((t) => ({ slotLabel: t.slotLabel, filename: t.filename }));
      missingSlotsPrompt = buildFlowAgentBrief({
        productTitle,
        analysis,
        prompts: targetPrompts,
        slotTemplates: targetTemplates,
      }).allInOnePrompt;
    }
  }

  return {
    productId: detail.product.id,
    itemNumber: detail.product.item_number,
    title: productTitle,
    refFiles,
    templateFiles,
    prompts: promptList,
    existingSlotKeys,
    missingSlotIds,
    targetSlotIds,
    allInOnePrompt: brief.allInOnePrompt,
    missingSlotsPrompt,
    videoPrompt: brief.videoPrompt,
  };
}

function parseFlowResultJson(stdout: string): FlowRunnerResultPayload | null {
  const marker = "FLOW_RESULT_JSON:";
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? "";
    const idx = line.indexOf(marker);
    if (idx !== -1) {
      const raw = line.slice(idx + marker.length).trim();
      try {
        return JSON.parse(raw) as FlowRunnerResultPayload;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function safeKillChild(child: ChildProcess | null): void {
  if (!child || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // Ignore kill errors during shutdown/cancel.
  }
}

export function createFlowService(options: FlowServiceOptions): FlowService {
  const { db, assetStore, dataDir, sseBus, repoRoot } = options;
  const profileDir = path.join(dataDir, "flow-chrome-profile");
  const runnerScript = options.runnerScriptPath ?? path.join(repoRoot, "scripts", "flow-runner.mjs");

  let loginChild: ChildProcess | null = null;
  let lastLoginErrorOverride: string | null = null;
  let rateLimited = false;
  let rateLimitMessage: string | null = null;
  let rateLimitedAt: string | null = null;
  const activeByTaskId = new Map<string, ActiveFlowBatch>();
  const activeBatches = new Set<ActiveFlowBatch>();

  const resolveBrowserState = () => {
    const browserPreference = parseBrowserPreference(getSetting(db, FLOW_BROWSER_SETTING_KEY));
    const systemDefaultBrowserId = detectSystemDefaultBrowserId();
    const availableBrowsers = listBrowserOptions(systemDefaultBrowserId);
    const activeBrowser = resolveActiveBrowser(
      browserPreference,
      availableBrowsers,
      systemDefaultBrowserId
    );
    const activeProfileDir = resolveProfileDir(dataDir, activeBrowser?.id ?? null);
    return {
      browserPreference,
      systemDefaultBrowserId,
      availableBrowsers,
      activeBrowser,
      activeProfileDir,
    };
  };

  const getStatus = (): FlowStatusInfo => {
    const {
      browserPreference,
      systemDefaultBrowserId,
      availableBrowsers,
      activeBrowser,
      activeProfileDir,
    } = resolveBrowserState();
    const {
      profileInitialized,
      cookiesFound,
      signedIn,
      verifiedAt,
      lastLoginError,
    } = checkProfileCookies(activeProfileDir);
    return {
      browserFound: Boolean(activeBrowser?.installed),
      browserId: activeBrowser?.id ?? null,
      browserName: activeBrowser?.name ?? null,
      browserPath: activeBrowser?.path ?? null,
      browserPreference,
      systemDefaultBrowserId,
      availableBrowsers,
      profileDir: activeProfileDir,
      profileInitialized,
      cookiesFound,
      signedIn,
      verifiedAt,
      lastLoginError: signedIn ? null : lastLoginErrorOverride ?? lastLoginError,
      rateLimited,
      rateLimitMessage,
      rateLimitedAt,
      loginInProgress: loginChild !== null && loginChild.exitCode === null,
      activeTaskIds: [...activeByTaskId.keys()],
    };
  };

  const broadcastFlowStatus = (message?: string) => {
    sseBus.broadcast({
      type: "flow.status",
      message,
      payload: getStatus() as unknown as Record<string, unknown>,
    });
  };

  const clearRateLimit = (): FlowStatusInfo => {
    rateLimited = false;
    rateLimitMessage = null;
    rateLimitedAt = null;
    const status = getStatus();
    broadcastFlowStatus("Cleared Google Flow rate-limit notice.");
    return status;
  };

  const setBrowserPreference = (pref: FlowBrowserPreference): FlowStatusInfo => {
    setSetting(db, FLOW_BROWSER_SETTING_KEY, pref);
    const status = getStatus();
    broadcastFlowStatus(`Google Flow browser set to ${pref === "auto" ? `Default (${status.browserName ?? "auto"})` : status.browserName ?? pref}.`);
    return status;
  };

  const launchLogin = () => {
    if (loginChild && loginChild.exitCode === null) {
      return { ok: true, alreadyRunning: true, status: getStatus() };
    }
    loginChild = null;
    lastLoginErrorOverride = null;
    rateLimited = false;
    rateLimitMessage = null;
    rateLimitedAt = null;
    const { activeBrowser, activeProfileDir } = resolveBrowserState();
    fs.mkdirSync(activeProfileDir, { recursive: true });
    const args = [runnerScript, "--login-only", "--profile", activeProfileDir];
    if (activeBrowser?.path) {
      args.push("--browser", activeBrowser.path);
    }
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    loginChild = child;
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    broadcastFlowStatus("Opened Google Flow sign-in browser window.");

    const onDone = (code: number | null) => {
      if (loginChild === child) {
        loginChild = null;
      }
      const parsed = parseFlowResultJson(stdout);
      if (parsed?.ok) {
        lastLoginErrorOverride = null;
      } else {
        lastLoginErrorOverride =
          parsed?.error ||
          stderr.trim().slice(-300) ||
          (code === 0 ? null : "Google Flow sign-in was not detected.");
      }
      broadcastFlowStatus(
        parsed?.ok
          ? "Google Flow sign-in verified."
          : lastLoginErrorOverride || "Google Flow sign-in window closed."
      );
    };

    child.once("exit", onDone);
    child.once("error", () => onDone(1));

    return { ok: true, alreadyRunning: false, status: getStatus() };
  };

  const verifyAuth = async (): Promise<FlowStatusInfo> => {
    const { activeBrowser, activeProfileDir } = resolveBrowserState();
    if (!activeBrowser?.path || !fs.existsSync(activeProfileDir)) {
      lastLoginErrorOverride = !activeBrowser?.path
        ? "No supported Chromium browser found."
        : "No saved browser profile yet — click Connect Google Flow.";
      return getStatus();
    }
    await new Promise<void>((resolve) => {
      const child = spawn(
        process.execPath,
        [runnerScript, "--verify-only", "--profile", activeProfileDir, "--browser", activeBrowser.path!],
        { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] }
      );
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("exit", () => {
        const parsed = parseFlowResultJson(stdout);
        lastLoginErrorOverride = parsed?.ok
          ? null
          : parsed?.error || stderr.trim().slice(-300) || "Google Flow is not signed in.";
        if (parsed?.ok) {
          rateLimited = false;
          rateLimitMessage = null;
          rateLimitedAt = null;
        }
        resolve();
      });
      child.once("error", () => {
        lastLoginErrorOverride = "Failed to verify Google Flow session.";
        resolve();
      });
    });
    const status = getStatus();
    broadcastFlowStatus(status.signedIn ? "Google Flow session verified." : "Google Flow not signed in.");
    return status;
  };

  const runFlowTasks = (input: RunFlowTasksInput) => {
    const { tasks, flowConfig, onlyMissingSlots, serverUrl, waitForPrompts } = input;
    if (tasks.length === 0) {
      return { started: false, taskIds: [] };
    }

    const claimedTasks: AgentTask[] = [];
    for (const task of tasks) {
      const current = getTask(db, task.id);
      if (!current) continue;
      if (current.status === "cancelled") continue;

      let active = current;
      if (current.status === "queued") {
        active = claimTask(db, current.id);
      }

      if (waitForPrompts) {
        const updated = updateTask(db, active.id, {
          status: "processing",
          stageEvent: {
            stage: "flow.warmup",
            status: "started",
            note: "Pre-warming Google Flow browser in parallel...",
          },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
        claimedTasks.push(updated);
      } else {
        const updated = updateTask(db, active.id, {
          status: "processing",
          progressPercent: Math.max(active.progress_percent, 10),
          progressMessage: "Launching Google Flow runner...",
          stageEvent: {
            stage: "flow.launch",
            status: "started",
            note: "Launching Google Flow runner...",
          },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
        claimedTasks.push(updated);
      }
    }

    if (claimedTasks.length === 0) {
      return { started: false, taskIds: [] };
    }

    // Reset any prior rate-limit banner when starting a fresh Flow run.
    rateLimited = false;
    rateLimitMessage = null;
    rateLimitedAt = null;

    const productIds: string[] = [];
    const taskMap: Record<string, string> = {};
    for (const t of claimedTasks) {
      if (!t.product_id) continue;
      if (!productIds.includes(t.product_id)) {
        productIds.push(t.product_id);
      }
      taskMap[t.product_id] = t.id;
    }

    const { activeBrowser, activeProfileDir } = resolveBrowserState();
    const args = [
      runnerScript,
      "--products",
      productIds.join(","),
      "--task-map",
      JSON.stringify(taskMap),
      "--profile",
      activeProfileDir,
      "--server",
      serverUrl,
    ];

    if (flowConfig?.concurrency !== undefined) {
      args.push("--concurrency", String(flowConfig.concurrency));
    }
    if (flowConfig?.model) {
      args.push("--model", flowConfig.model);
    }
    if (flowConfig?.ratio) {
      args.push("--ratio", flowConfig.ratio);
    }
    if (flowConfig?.outputs !== undefined) {
      args.push("--outputs", String(flowConfig.outputs));
    }
    if (flowConfig?.resolution) {
      args.push("--resolution", flowConfig.resolution);
    }
    if (flowConfig?.thinking) {
      args.push("--thinking", flowConfig.thinking);
    }
    if (flowConfig?.timeoutSec !== undefined) {
      args.push("--timeout", String(flowConfig.timeoutSec));
    }
    if (flowConfig?.browser) {
      args.push("--browser", flowConfig.browser);
    } else if (activeBrowser?.path) {
      args.push("--browser", activeBrowser.path);
    }
    if (waitForPrompts) {
      args.push("--wait-for-prompts");
    }

    if (onlyMissingSlots && productIds.length === 1) {
      try {
        const manifest = buildFlowManifest(db, assetStore, productIds[0]!);
        if (manifest.missingSlotIds.length > 0) {
          args.push("--slots", manifest.missingSlotIds.join(","));
        }
      } catch {
        // Proceed without --slots filter if manifest lookup fails.
      }
    }

    fs.mkdirSync(profileDir, { recursive: true });
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const batch: ActiveFlowBatch = {
      child,
      taskIds: new Set(claimedTasks.map((t) => t.id)),
      cancelledIds: new Set<string>(),
    };
    activeBatches.add(batch);
    for (const taskId of batch.taskIds) {
      activeByTaskId.set(taskId, batch);
    }

    let stdout = "";
    let stderr = "";
    let stdoutLineBuf = "";
    const handleLiveProgressLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith("[flow-runner]")) return;

      const prodMatch = line.match(/\[flow-runner\]\s+\[([^\]]+)\]\s+(.*)$/);
      const matchedProductId = prodMatch?.[1] ?? null;
      const body = prodMatch ? prodMatch[2]! : line.replace(/^\[flow-runner\]\s*/, "");

      const targetTask = matchedProductId
        ? claimedTasks.find((t) => t.product_id === matchedProductId)
        : claimedTasks.length === 1
          ? claimedTasks[0]
          : undefined;
      if (!targetTask || batch.cancelledIds.has(targetTask.id)) return;

      const fresh = getTask(db, targetTask.id);
      if (!fresh || fresh.status === "cancelled" || fresh.status === "completed") return;

      let pct: number | null = null;
      let stage = "";
      let stageStatus: "started" | "done" = "started";
      let note = "";
      let metrics: Record<string, string | number | boolean> | undefined;

      const warmMatch = body.match(/Project pre-warmed \(waiting for prompts\):\s*(https?:\/\/\S+)/i);
      const projMatch = body.match(/Created project:\s*(https?:\/\/\S+)/i);
      const capMatch = body.match(/Captured image #(\d+)/i);
      const rateLimitMatch = body.match(/^RATE_LIMITED:\s*(.+)$/i);

      if (rateLimitMatch) {
        const detail = rateLimitMatch[1]!.trim();
        rateLimited = true;
        rateLimitMessage =
          `Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying. (${detail})`;
        rateLimitedAt = rateLimitedAt ?? new Date().toISOString();
        const updated = updateTask(db, fresh.id, {
          status: "processing",
          progressPercent: fresh.progress_percent,
          progressMessage: "Google Flow rate limit reached — stopping Flow...",
          stageEvent: {
            stage: "flow.rate_limit",
            status: "failed",
            note: rateLimitMessage,
          },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
        broadcastFlowStatus(rateLimitMessage);
        return;
      }

      if (warmMatch) {
        const updated = updateTask(db, fresh.id, {
          status: "processing",
          progressPercent: fresh.progress_percent,
          stageEvent: {
            stage: "flow.warmup",
            status: "done",
            note: "Flow project pre-warmed in parallel while AI drafts copy.",
            metrics: { projectUrl: warmMatch[1]! },
          },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
        return;
      }

      if (projMatch) {
        pct = 52;
        stage = "flow.launch";
        stageStatus = "done";
        note = "Created Google Flow project.";
        metrics = { projectUrl: projMatch[1]! };
      } else if (/uploaded to library|Uploaded \d+ ref image/i.test(body)) {
        pct = 60;
        stage = "flow.upload";
        stageStatus = "done";
        note = "Uploaded reference images to Flow library.";
      } else if (/Attached \d+\/\d+ ref image/i.test(body)) {
        pct = 65;
        stage = "flow.attach";
        stageStatus = "done";
        note = body;
      } else if (/Submitted prompt/i.test(body)) {
        pct = 70;
        stage = "flow.generate";
        stageStatus = "started";
        note = "Generating 5 scenes in Google Flow...";
      } else if (/Detected \d+ generated tile|Extracting tile/i.test(body)) {
        pct = 82;
        stage = "flow.capture";
        stageStatus = "started";
        note = "Extracting full-res 1K scenes...";
      } else if (capMatch) {
        const n = Number(capMatch[1]);
        pct = Math.min(95, 84 + n * 2);
        stage = "scrub";
        stageStatus = "started";
        note = `Captured & scrubbing scene #${n}...`;
      }

      if (pct !== null && stage) {
        const updated = updateTask(db, fresh.id, {
          status: "processing",
          progressPercent: Math.max(fresh.progress_percent, pct),
          progressMessage: note,
          stageEvent: { stage, status: stageStatus, note, metrics },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      stdoutLineBuf += text;
      let nl = stdoutLineBuf.indexOf("\n");
      while (nl !== -1) {
        const line = stdoutLineBuf.slice(0, nl).replace(/\r$/, "");
        stdoutLineBuf = stdoutLineBuf.slice(nl + 1);
        try {
          handleLiveProgressLine(line);
        } catch {
          // ignore progress parse errors
        }
        nl = stdoutLineBuf.indexOf("\n");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const finalize = (code: number | null, spawnError?: Error) => {
      activeBatches.delete(batch);
      for (const taskId of batch.taskIds) {
        if (activeByTaskId.get(taskId) === batch) {
          activeByTaskId.delete(taskId);
        }
      }

      const parsed = parseFlowResultJson(stdout);
      const batchRateLimited =
        parsed?.status === "rate_limited" ||
        Boolean(parsed?.results?.some((item) => item.status === "rate_limited" || item.rateLimited));

      if (parsed?.status === "ok" && !batchRateLimited) {
        rateLimited = false;
        rateLimitMessage = null;
        rateLimitedAt = null;
      }
      if (parsed?.status === "auth_required") {
        writeAuthState(activeProfileDir, {
          verified: false,
          reason: parsed.error || "Google Flow sign-in required.",
        });
        lastLoginErrorOverride = parsed.error || "Google Flow sign-in required.";
        broadcastFlowStatus("Google Flow sign-in required.");
      }
      if (batchRateLimited) {
        const firstLimited = parsed?.results?.find(
          (item) => item.status === "rate_limited" || item.rateLimited
        );
        rateLimited = true;
        rateLimitedAt = rateLimitedAt ?? new Date().toISOString();
        rateLimitMessage =
          firstLimited?.error ||
          parsed?.error ||
          rateLimitMessage ||
          "Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying.";
      }
      const resultsByTaskId = new Map<string, FlowRunnerItemResult>();
      const resultsByProductId = new Map<string, FlowRunnerItemResult>();
      for (const item of parsed?.results ?? []) {
        if (item.taskId) resultsByTaskId.set(item.taskId, item);
        if (item.productId) resultsByProductId.set(item.productId, item);
      }

      for (const task of claimedTasks) {
        if (batch.cancelledIds.has(task.id)) continue;
        const fresh = getTask(db, task.id);
        if (!fresh || fresh.status === "cancelled" || fresh.status === "failed") continue;

        const itemResult =
          resultsByTaskId.get(task.id) ??
          (task.product_id ? resultsByProductId.get(task.product_id) : undefined);

        if (itemResult) {
          if (itemResult.status === "cancelled") {
            continue;
          }
          if (itemResult.importedCount > 0) {
            sseBus.broadcast({
              type: "scene.imported",
              shopId: fresh.shop_id,
              productId: fresh.product_id,
              taskId: fresh.id,
              message: `Imported ${itemResult.importedCount} Google Flow scene(s).`,
              payload: {
                importedCount: itemResult.importedCount,
                capturedCount: itemResult.capturedCount,
                expectedCount: itemResult.expectedCount,
                allCleanVerified: itemResult.allCleanVerified,
              },
            });
          }

          const isRateLimited =
            itemResult.status === "rate_limited" || Boolean(itemResult.rateLimited);
          const isOk = itemResult.status === "ok";
          const isPartial = itemResult.status === "partial";
          const nextStatus = isOk
            ? "completed"
            : isPartial
              ? "completed"
              : "failed";
          const message = isOk
            ? `Imported ${itemResult.importedCount}/${itemResult.expectedCount} Flow scene(s).`
            : isPartial
              ? `Partial: imported ${itemResult.importedCount}/${itemResult.expectedCount} Flow scene(s).`
              : itemResult.error ||
                (isRateLimited ? rateLimitMessage : null) ||
                `Google Flow finished with status: ${itemResult.status}`;

          const updated = updateTask(db, fresh.id, {
            status: nextStatus,
            progressPercent: isOk || isPartial ? 100 : fresh.progress_percent,
            progressMessage: isRateLimited
              ? "Google Flow rate limit reached — Flow stopped."
              : message,
            result: {
              ...(itemResult as unknown as Record<string, unknown>),
              ...(isRateLimited ? { rateLimited: true } : {}),
            },
            errorMessage: isOk || isPartial ? null : message,
            stageEvent: {
              stage: isRateLimited ? "flow.rate_limit" : "flow.finish",
              status: isOk ? "done" : isPartial ? "warn" : "failed",
              note: message,
              metrics: {
                capturedCount: itemResult.capturedCount,
                expectedCount: itemResult.expectedCount,
                importedCount: itemResult.importedCount,
                durationSec: itemResult.durationSec,
                ...(isRateLimited ? { rateLimited: true } : {}),
              },
            },
          });
          sseBus.broadcast({
            type: "task.updated",
            shopId: updated.shop_id,
            productId: updated.product_id,
            taskId: updated.id,
            message: updated.progress_message,
          });
          continue;
        }

        if (batchRateLimited) {
          const message =
            rateLimitMessage ||
            "Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying.";
          const updated = updateTask(db, fresh.id, {
            status: "failed",
            progressPercent: fresh.progress_percent,
            progressMessage: "Google Flow rate limit reached — Flow stopped.",
            result: {
              status: "rate_limited",
              rateLimited: true,
              error: message,
            },
            errorMessage: message,
            stageEvent: {
              stage: "flow.rate_limit",
              status: "failed",
              note: message,
              metrics: { rateLimited: true },
            },
          });
          sseBus.broadcast({
            type: "task.updated",
            shopId: updated.shop_id,
            productId: updated.product_id,
            taskId: updated.id,
            message: updated.progress_message,
          });
          continue;
        }

        const fallbackMsg =
          spawnError?.message ||
          parsed?.error ||
          stderr.trim().slice(-400) ||
          (code === 0
            ? "Google Flow finished without per-task result."
            : `Google Flow runner exited with code ${code ?? "unknown"}.`);
        const failed = parsed?.status !== "ok" && code !== 0;

        const updated = updateTask(db, fresh.id, {
          status: failed ? "failed" : "completed",
          progressPercent: failed ? fresh.progress_percent : 100,
          progressMessage: fallbackMsg,
          result: parsed ? (parsed as unknown as Record<string, unknown>) : null,
          errorMessage: failed ? fallbackMsg : null,
          stageEvent: {
            stage: "flow.finish",
            status: failed ? "failed" : "done",
            note: fallbackMsg,
          },
        });
        sseBus.broadcast({
          type: "task.updated",
          shopId: updated.shop_id,
          productId: updated.product_id,
          taskId: updated.id,
          message: updated.progress_message,
        });
      }

      broadcastFlowStatus(batchRateLimited ? rateLimitMessage ?? undefined : undefined);
    };

    child.once("exit", (code) => finalize(code));
    child.once("error", (err) => finalize(1, err));

    broadcastFlowStatus(`Running Google Flow for ${claimedTasks.length} task(s).`);

    return {
      started: true,
      taskIds: claimedTasks.map((t) => t.id),
      pid: child.pid,
    };
  };

  const cancelTask = (taskId: string): boolean => {
    const batch = activeByTaskId.get(taskId);
    if (!batch) return false;
    batch.cancelledIds.add(taskId);
    activeByTaskId.delete(taskId);

    const allCancelled = [...batch.taskIds].every((id) =>
      batch.cancelledIds.has(id)
    );
    if (allCancelled) {
      safeKillChild(batch.child);
    }
    return true;
  };

  const close = () => {
    safeKillChild(loginChild);
    loginChild = null;
    for (const batch of [...activeBatches]) {
      safeKillChild(batch.child);
    }
    activeBatches.clear();
    activeByTaskId.clear();
  };

  return {
    getStatus,
    setBrowserPreference,
    launchLogin,
    verifyAuth,
    clearRateLimit,
    runFlowTasks,
    cancelTask,
    close,
  };
}
