import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildProductContactSheet,
  claimTask,
  getProductDetail,
  getTask,
  resolveEffectiveSceneSlots,
  runPool,
  saveDraft,
  savePromptPack,
  updateTask,
  type AgentTask,
  type AssetStore,
  type StudioDb,
  type TaskKind,
} from "@open-etsy-studio/core";
import {
  buildProviderOptions,
  detectCliBinaries,
  isCliProvider,
  loadWorkerConfig,
  maskWorkerConfig,
  resolveModelForProvider,
  resolveProviderChain,
  runDirectProvider,
  saveWorkerConfig,
  testProviderConnection,
  type AiProviderId,
  type AiWorkerConfigPatch,
  type DirectImageInput,
  type PublicAiWorkerConfig,
  type WorkerProviderOption,
  type WorkerTestResult,
} from "./ai-providers.js";
import {
  autoHealDraft,
  buildCombinedCopyAndPromptsPrompt,
  buildCopyOnlyPrompt,
  buildScenePromptsOnlyPrompt,
  buildTileZoomGuidance,
  parseCliJsonOutput,
  type CliShopProfileContext,
} from "./cli-prompts.js";
import {
  AGY_CONFIG_DIR_SUFFIX,
  buildJobInstruction,
  buildProviderInvocation,
  buildSpawnPlan,
  killProcessTree,
  type CliProviderName,
} from "./cli-sandbox.js";
import type { FlowConfigInput, FlowService } from "./flow-service.js";
import type { StudioSseBus } from "./sse.js";

const DEFAULT_CLI_TIMEOUT_MS = 240_000;
const MAX_CONCURRENT_JOBS = 3;

export interface CliExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export type CliCommandExecutor = (
  command: string,
  args: string[],
  opts: {
    cwd: string;
    timeoutMs: number;
    onProcess?: (child: ChildProcess) => void;
    onStdoutLine?: (line: string) => void;
  }
) => Promise<CliExecResult>;

export interface CliWorkerStatus {
  available: boolean;
  enabled: boolean;
  provider: AiProviderId | null;
  binaryPath: string | null;
  model: string | null;
  availableProviders: AiProviderId[];
  activeTaskIds: string[];
  config: PublicAiWorkerConfig;
  providers: WorkerProviderOption[];
}

export interface CliWorkerServiceOptions {
  db: StudioDb;
  assetStore: AssetStore;
  dataDir: string;
  sseBus: StudioSseBus;
  flowService: FlowService;
  executor?: CliCommandExecutor;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface CliWorkerService {
  getStatus(): CliWorkerStatus;
  setEnabled(enabled: boolean): CliWorkerStatus;
  updateConfig(patch: AiWorkerConfigPatch): CliWorkerStatus;
  testProvider(providerId?: AiProviderId): Promise<WorkerTestResult>;
  canAutoHandle(kind: TaskKind): boolean;
  cancelTask(taskId: string): boolean;
  runTasks(tasks: AgentTask[], serverUrl: string): Promise<void>;
  close(): void;
}

function extFromAssetPath(relPath: string): string {
  const ext = path.extname(relPath).replace(/^\./, "").toLowerCase();
  if (ext === "jpeg") return "jpg";
  if (ext === "jpg" || ext === "png" || ext === "webp") return ext;
  return "jpg";
}

const defaultCliExecutor: CliCommandExecutor = (command, args, opts) =>
  new Promise((resolve, reject) => {
    let plan;
    try {
      plan = buildSpawnPlan(command, args);
    } catch (err) {
      reject(err);
      return;
    }
    const child = spawn(plan.file, plan.args, {
      cwd: opts.cwd,
      shell: plan.shell,
      detached: plan.detached,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    opts.onProcess?.(child);

    let stdout = "";
    let stderr = "";
    let lineBuf = "";
    const timer = setTimeout(() => {
      killProcessTree(child.pid);
    }, opts.timeoutMs);

    child.stdout?.on("data", (chunk) => {
      const s = String(chunk);
      stdout += s;
      if (opts.onStdoutLine) {
        lineBuf += s;
        let idx = lineBuf.indexOf("\n");
        while (idx !== -1) {
          const line = lineBuf.slice(0, idx).replace(/\r$/, "");
          lineBuf = lineBuf.slice(idx + 1);
          if (line.trim()) {
            try {
              opts.onStdoutLine(line);
            } catch {
              // ignore callback failures
            }
          }
          idx = lineBuf.indexOf("\n");
        }
      }
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (opts.onStdoutLine && lineBuf.trim()) {
        try {
          opts.onStdoutLine(lineBuf.replace(/\r$/, ""));
        } catch {
          // ignore callback failures
        }
      }
      resolve({ stdout, stderr, code });
    });
  });

function isTaskCancelled(db: StudioDb, taskId: string): boolean {
  const row = getTask(db, taskId);
  return row?.status === "cancelled";
}

function buildShopContext(shop: Record<string, unknown>): CliShopProfileContext {
  return {
    shop_name: typeof shop.shop_name === "string" ? shop.shop_name : undefined,
    voice: typeof shop.voice === "string" ? shop.voice : undefined,
    brand_profile: typeof shop.brand_profile === "string" ? shop.brand_profile : undefined,
    description_structure:
      typeof shop.description_structure === "string" ? shop.description_structure : undefined,
    formatting_rules: typeof shop.formatting_rules === "string" ? shop.formatting_rules : undefined,
    seo_rules: typeof shop.seo_rules === "string" ? shop.seo_rules : undefined,
    banned_language: typeof shop.banned_language === "string" ? shop.banned_language : undefined,
    policy_footer: typeof shop.policy_footer === "string" ? shop.policy_footer : undefined,
    require_policy_footer:
      typeof shop.policy_footer === "string" && shop.policy_footer.trim().length > 0,
    scene_design_theme:
      typeof shop.scene_design_theme === "string" ? shop.scene_design_theme : undefined,
  };
}

function safeRmDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors on Windows file locks
  }
}

function extractCopyDraft(payload: Record<string, unknown>) {
  const listing = (payload.listing ?? payload) as Record<string, unknown>;
  const title = typeof listing.title === "string" ? listing.title.trim() : "";
  const description = typeof listing.description === "string" ? listing.description.trim() : "";
  const category = typeof listing.category === "string" ? listing.category.trim() : "";
  const tags = Array.isArray(listing.tags)
    ? listing.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  return { title, description, category, tags };
}

function extractScenePromptsPayload(
  payload: Record<string, unknown>,
  manifestImages: Array<{ position: number; id: string }>
) {
  const sp =
    payload.scenePrompts && typeof payload.scenePrompts === "object"
      ? (payload.scenePrompts as Record<string, unknown>)
      : payload;
  const rawPrompts = Array.isArray(sp.prompts) ? sp.prompts : [];
  const resolveTile = (tileNum: unknown): string | null => {
    if (typeof tileNum !== "number" || !Number.isInteger(tileNum) || tileNum < 1) return null;
    const found = manifestImages.find((m) => m.position === tileNum);
    return found?.id ?? null;
  };
  const flowTileNumber =
    typeof sp.flowTileNumber === "number" && Number.isInteger(sp.flowTileNumber)
      ? sp.flowTileNumber
      : 1;
  const flowReferenceImageId =
    (typeof sp.flowReferenceImageId === "string" && sp.flowReferenceImageId.trim()) ||
    resolveTile(flowTileNumber);

  const prompts = rawPrompts.map((entry, idx) => {
    const obj = (entry ?? {}) as Record<string, unknown>;
    const tileNumber =
      typeof obj.tileNumber === "number" && Number.isInteger(obj.tileNumber)
        ? obj.tileNumber
        : undefined;
    const referenceImageId =
      (typeof obj.referenceImageId === "string" && obj.referenceImageId.trim()) ||
      (tileNumber ? resolveTile(tileNumber) : null) ||
      undefined;
    return {
      id: typeof obj.id === "string" ? obj.id : `slot-${idx + 1}`,
      slotId: typeof obj.id === "string" ? obj.id : `slot-${idx + 1}`,
      label: typeof obj.label === "string" ? obj.label : `Scene ${idx + 1}`,
      prompt: typeof obj.prompt === "string" ? obj.prompt : "",
      ...(tileNumber ? { tileNumber } : {}),
      ...(referenceImageId ? { referenceImageId } : {}),
    };
  });

  return {
    analysis: sp.analysis && typeof sp.analysis === "object" ? sp.analysis : null,
    flowPrompt: typeof sp.flowPrompt === "string" ? sp.flowPrompt : "",
    flowTileNumber,
    flowReferenceImageId,
    prompts,
  };
}

export function createCliWorkerService(options: CliWorkerServiceOptions): CliWorkerService {
  const { db, assetStore, dataDir, sseBus, flowService } = options;
  const executor = options.executor ?? defaultCliExecutor;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;

  const activeChildren = new Map<string, ChildProcess>();
  const activeAbortControllers = new Map<string, AbortController>();
  const cancelledIds = new Set<string>();
  const activeTaskIds = new Set<string>();

  const detectCliPaths = (): Partial<Record<CliProviderName, string>> => {
    if (options.executor) {
      return { agy: "mock-executor" };
    }
    return detectCliBinaries();
  };

  const getStatus = (): CliWorkerStatus => {
    const config = loadWorkerConfig(db);
    const cliPaths = detectCliPaths();
    const providers = buildProviderOptions(config, cliPaths);
    const chain = resolveProviderChain(config, cliPaths);
    const activeProvider = chain[0] ?? null;
    const binaryPath =
      activeProvider && isCliProvider(activeProvider)
        ? cliPaths[activeProvider] ?? null
        : null;
    const model = activeProvider
      ? resolveModelForProvider(activeProvider, config)
      : null;

    return {
      available: providers.some((p) => p.available),
      enabled: config.enabled && config.mode !== "mcp_only",
      provider: activeProvider,
      binaryPath,
      model,
      availableProviders: providers.filter((p) => p.available).map((p) => p.id),
      activeTaskIds: [...activeTaskIds],
      config: maskWorkerConfig(config),
      providers,
    };
  };

  const updateConfig = (patch: AiWorkerConfigPatch): CliWorkerStatus => {
    saveWorkerConfig(db, patch);
    return getStatus();
  };

  const setEnabled = (enabled: boolean): CliWorkerStatus => {
    return updateConfig({ enabled });
  };

  const testProvider = async (providerId?: AiProviderId): Promise<WorkerTestResult> => {
    const config = loadWorkerConfig(db);
    const cliPaths = detectCliPaths();
    const chain = resolveProviderChain(config, cliPaths);
    const target = providerId ?? chain[0] ?? "agy";
    return testProviderConnection(target, config, cliPaths, options.fetchImpl);
  };

  const AUTO_HANDLED_KINDS = new Set<TaskKind>([
    "copywriting.create",
    "copywriting.tweak",
    "scene.prompts",
    "scene.flow",
  ]);

  const canAutoHandle = (kind: TaskKind): boolean => {
    if (!AUTO_HANDLED_KINDS.has(kind)) return false;
    const config = loadWorkerConfig(db);
    if (!config.enabled || config.mode === "mcp_only") return false;
    const chain = resolveProviderChain(config, detectCliPaths());
    return chain.length > 0;
  };

  const cancelTask = (taskId: string): boolean => {
    const wasActive =
      activeTaskIds.has(taskId) ||
      activeChildren.has(taskId) ||
      activeAbortControllers.has(taskId);
    if (wasActive) {
      cancelledIds.add(taskId);
      const child = activeChildren.get(taskId);
      if (child?.pid) {
        killProcessTree(child.pid);
      }
      const ctrl = activeAbortControllers.get(taskId);
      if (ctrl) {
        ctrl.abort();
      }
    }
    return wasActive;
  };

  const pushProgress = (
    taskId: string,
    updates: Parameters<typeof updateTask>[2]
  ) => {
    const updated = updateTask(db, taskId, updates);
    sseBus.broadcast({
      type: "task.updated",
      shopId: updated.shop_id,
      productId: updated.product_id,
      taskId: updated.id,
      message: updated.progress_message,
      payload: { status: updated.status },
    });
    return updated;
  };

  const invokeProviderChain = async (params: {
    taskId: string;
    jailDir: string;
    instruction: string;
    promptText: string;
    imageFiles: DirectImageInput[];
    providers: AiProviderId[];
  }): Promise<{ provider: AiProviderId; model: string; parsed: Record<string, unknown> }> => {
    const config = loadWorkerConfig(db);
    const errors: string[] = [];

    for (let i = 0; i < params.providers.length; i += 1) {
      const provider = params.providers[i]!;
      if (cancelledIds.has(params.taskId) || isTaskCancelled(db, params.taskId)) {
        throw new Error("Task cancelled by user.");
      }

      const model = resolveModelForProvider(provider, config);
      try {
        if (isCliProvider(provider)) {
          const inv = buildProviderInvocation(
            provider,
            params.instruction,
            params.jailDir,
            model || undefined,
            { imagePaths: params.imageFiles.map((f) => f.path) }
          );
          const res = await executor(inv.command, inv.args, {
            cwd: params.jailDir,
            timeoutMs,
            onProcess: (child) => {
              activeChildren.set(params.taskId, child);
            },
          });
          activeChildren.delete(params.taskId);
          if (cancelledIds.has(params.taskId) || isTaskCancelled(db, params.taskId)) {
            throw new Error("Task cancelled by user.");
          }
          if (res.code !== 0 && !res.stdout.trim()) {
            throw new Error(res.stderr.trim() || `Exited with code ${res.code}`);
          }
          const parsed = parseCliJsonOutput(res.stdout);
          return { provider, model, parsed };
        }

        // Tier 2 Direct Multimodal API
        const controller = new AbortController();
        activeAbortControllers.set(params.taskId, controller);
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const direct = await runDirectProvider({
            providerId: provider,
            config,
            promptText: params.promptText,
            imageFiles: params.imageFiles,
            signal: controller.signal,
            fetchImpl: options.fetchImpl,
          });
          if (cancelledIds.has(params.taskId) || isTaskCancelled(db, params.taskId)) {
            throw new Error("Task cancelled by user.");
          }
          const parsed = parseCliJsonOutput(direct.stdout);
          return { provider, model: direct.model, parsed };
        } finally {
          clearTimeout(timer);
          activeAbortControllers.delete(params.taskId);
        }
      } catch (err) {
        activeChildren.delete(params.taskId);
        activeAbortControllers.delete(params.taskId);
        if (cancelledIds.has(params.taskId) || isTaskCancelled(db, params.taskId)) {
          throw new Error("Task cancelled by user.");
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        errors.push(`${provider}: ${errMsg}`);
        const nextProvider = params.providers[i + 1];
        if (nextProvider) {
          pushProgress(params.taskId, {
            status: "processing",
            progressMessage: `${provider} failed — failing over to ${nextProvider}...`,
            stageEvent: {
              stage: "copy",
              status: "warn",
              note: `Failover: ${provider} failed (${errMsg.slice(0, 120)}) -> trying ${nextProvider}.`,
            },
          });
        }
      }
    }

    throw new Error(`All AI providers failed. ${errors.join(" | ")}`);
  };

  const runSingleTask = async (task: AgentTask): Promise<AgentTask | null> => {
    if (!task.product_id) return null;
    if (cancelledIds.has(task.id) || isTaskCancelled(db, task.id)) return null;

    const config = loadWorkerConfig(db);
    const chain = resolveProviderChain(config, detectCliPaths());
    if (chain.length === 0) {
      pushProgress(task.id, {
        status: "failed",
        errorMessage: "No local AI CLI or direct API provider is available.",
        stageEvent: { stage: "error", status: "failed", note: "No AI provider configured." },
      });
      return null;
    }

    activeTaskIds.add(task.id);
    let jailDir: string | null = null;
    let agyConfigDir: string | null = null;
    const startedAt = Date.now();

    try {
      const current = getTask(db, task.id);
      if (!current || current.status === "cancelled") return null;
      if (current.status === "queued") {
        claimTask(db, current.id);
      }

      const productId = task.product_id;
      const detail = getProductDetail(db, productId, { assetStore });
      if (!detail) {
        throw new Error(`Product not found: ${productId}`);
      }

      const primaryProvider = chain[0]!;
      const primaryModel = resolveModelForProvider(primaryProvider, config);

      pushProgress(task.id, {
        status: "processing",
        progressPercent: 12,
        progressMessage: `Building adaptive contact sheet (${config.imageScanMode})...`,
        stageEvent: {
          stage: "sheet",
          status: "started",
          note: `Preparing adaptive evidence sheet for ${primaryProvider}.`,
        },
      });

      const sheetStartMs = Date.now();
      const sheet = await buildProductContactSheet(db, productId, { assetStore, dataDir });
      const sheetSec = Number(((Date.now() - sheetStartMs) / 1000).toFixed(2));

      // Prepare locked temp job folder + sibling empty agy config dir
      const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-cli-job-"));
      jailDir = fs.realpathSync.native(rawDir);
      agyConfigDir = `${jailDir}${AGY_CONFIG_DIR_SUFFIX}`;
      fs.mkdirSync(agyConfigDir, { mode: 0o700, recursive: true });

      const contactSheetDest = path.join(jailDir, "contact-sheet.jpg");
      fs.copyFileSync(sheet.absolutePath, contactSheetDest);

      const imageFiles: DirectImageInput[] = [
        { path: contactSheetDest, mimeType: "image/jpeg" },
      ];
      let hasDetailSheet = false;
      if (
        config.imageScanMode !== "adaptive" &&
        sheet.detailSheetAbsolutePath &&
        fs.existsSync(sheet.detailSheetAbsolutePath)
      ) {
        const detailDest = path.join(jailDir, "detail-sheet.jpg");
        fs.copyFileSync(sheet.detailSheetAbsolutePath, detailDest);
        imageFiles.push({ path: detailDest, mimeType: "image/jpeg" });
        hasDetailSheet = true;
      }

      const tilesDir = path.join(jailDir, "tiles");
      fs.mkdirSync(tilesDir, { recursive: true });
      const tileExtMap: Record<number, string> = {};
      const pinnedSizingTiles: number[] = [];

      for (const entry of sheet.manifest.images) {
        if (!entry.local_path || !assetStore.assetExists(entry.local_path)) continue;
        const ext = extFromAssetPath(entry.local_path);
        const dest = path.join(tilesDir, `tile-${String(entry.position).padStart(2, "0")}.${ext}`);
        fs.copyFileSync(assetStore.resolvePath(entry.local_path), dest);
        tileExtMap[entry.position] = ext;
        if (entry.sizing) pinnedSizingTiles.push(entry.position);
      }

      pushProgress(task.id, {
        status: "processing",
        progressPercent: 26,
        progressMessage: `Contact sheet ready (${sheet.tilesCount} tiles @ ${sheet.tileSize ?? 512}px${hasDetailSheet ? " + detail sheet" : ""}).`,
        stageEvent: {
          stage: "sheet",
          status: "done",
          note: `Built ${sheet.tilesCount}-tile sheet (${sheet.width}×${sheet.height})${hasDetailSheet ? ` + detail-sheet (${(sheet.detailSheetTilePositions ?? []).map((n) => `#${n}`).join(",")})` : ""} in ${sheetSec}s.`,
          metrics: {
            durationSec: sheetSec,
            tilesCount: sheet.tilesCount,
            tilePx: sheet.tileSize ?? 512,
            detailTiles: hasDetailSheet ? (sheet.detailSheetTilePositions ?? []).length : 0,
            dedupedCount: sheet.dedupedCount ?? 0,
          },
        },
      });

      const shopSlots = resolveEffectiveSceneSlots(detail.shop.scene_slots);
      const shopProfile = buildShopContext(detail.shop as unknown as Record<string, unknown>);
      const tileZoomGuidance = buildTileZoomGuidance({
        tileCount: sheet.manifest.images.length,
        pinnedSizingTiles,
        tileExtMap,
        contactSheetTilePx: sheet.tileSize,
        detailSheetTilePositions: sheet.detailSheetTilePositions,
        imageScanMode: config.imageScanMode,
      });

      const isCopyOnly = task.kind === "copywriting.create" || task.kind === "copywriting.tweak";
      const isPromptsOnly = task.kind === "scene.prompts";
      const isFlow = task.kind === "scene.flow";

      const basePromptParams = {
        productTitle: detail.product.title,
        notes: detail.product.notes,
        shopProfile,
        tileZoomGuidance,
      };

      const promptText = isCopyOnly
        ? buildCopyOnlyPrompt({
            ...basePromptParams,
            isTweak: task.kind === "copywriting.tweak",
            parentDraft: detail.latestDraft
              ? {
                  title: detail.latestDraft.title,
                  description: detail.latestDraft.description,
                  tags: detail.latestDraft.tags,
                  category: detail.latestDraft.category,
                }
              : null,
            instruction:
              typeof task.payload?.instruction === "string" ? task.payload.instruction : null,
          })
        : isPromptsOnly && !task.payload?.includeCopywriting
          ? buildScenePromptsOnlyPrompt({
              ...basePromptParams,
              sceneSlots: shopSlots,
            })
          : buildCombinedCopyAndPromptsPrompt({
              ...basePromptParams,
              sceneSlots: shopSlots,
            });

      fs.writeFileSync(path.join(jailDir, "prompt.md"), promptText, "utf8");

      if (cancelledIds.has(task.id) || isTaskCancelled(db, task.id)) return null;

      pushProgress(task.id, {
        status: "processing",
        progressPercent: 32,
        progressMessage: `Running ${primaryProvider} (${config.speedProfile})...`,
        stageEvent: {
          stage: "copy",
          status: "started",
          note: `Running ${primaryProvider}${primaryModel ? ` · ${primaryModel}` : ""} (${config.speedProfile}).`,
          metrics: {
            provider: primaryProvider,
            speedProfile: config.speedProfile,
          },
        },
      });

      const aiStartMs = Date.now();
      const firstRun = await invokeProviderChain({
        taskId: task.id,
        jailDir,
        instruction: buildJobInstruction(hasDetailSheet, false),
        promptText,
        imageFiles,
        providers: chain,
      });
      let payload = firstRun.parsed;

      const wantsCopy = isCopyOnly || isFlow || Boolean(task.payload?.includeCopywriting);
      const wantsPrompts = isPromptsOnly || isFlow;

      let finalScore: number | null = null;
      let retried = false;
      let healedCount = 0;

      if (wantsCopy && (payload.listing || typeof payload.title === "string")) {
        let draftData = extractCopyDraft(payload);
        let healed = autoHealDraft(draftData, { policyFooter: shopProfile.policy_footer });
        healedCount += healed.healedActions.length;
        draftData = {
          title: healed.title,
          description: healed.description,
          category: healed.category,
          tags: healed.tags,
        };

        let evalResult = saveDraft(db, {
          productId,
          title: draftData.title,
          description: draftData.description,
          category: draftData.category,
          tags: draftData.tags,
        });
        finalScore = evalResult.qualityReport.score;

        const failedChecks = evalResult.qualityReport.checks
          .filter((c) => !c.passed)
          .map((c) => `- [fail] ${c.label}: ${c.detail}`);
        if (
          (evalResult.qualityReport.score < 85 || failedChecks.length > 0) &&
          !cancelledIds.has(task.id) &&
          !isTaskCancelled(db, task.id)
        ) {
          retried = true;
          const retryNote = [
            `Your previous draft scored ${evalResult.qualityReport.score}/100 and needs polish.`,
            "Fix every issue below while keeping all verified facts unchanged:",
            ...failedChecks,
            "",
            "Previous listing JSON:",
            JSON.stringify({
              listing: {
                title: draftData.title,
                description: draftData.description,
                tags: draftData.tags,
                category: draftData.category,
                price: null,
              },
            }),
          ].join("\n");
          fs.writeFileSync(path.join(jailDir, "retry.md"), retryNote, "utf8");
          try {
            const secondRun = await invokeProviderChain({
              taskId: task.id,
              jailDir,
              instruction: buildJobInstruction(hasDetailSheet, true),
              promptText: `${promptText}\n\n${retryNote}`,
              imageFiles,
              providers: [firstRun.provider],
            });
            payload = secondRun.parsed;
            const retryDraft = extractCopyDraft(payload);
            if (retryDraft.title && retryDraft.description) {
              healed = autoHealDraft(retryDraft, { policyFooter: shopProfile.policy_footer });
              healedCount += healed.healedActions.length;
              evalResult = saveDraft(db, {
                productId,
                title: healed.title,
                description: healed.description,
                category: healed.category,
                tags: healed.tags,
              });
              finalScore = evalResult.qualityReport.score;
            }
          } catch {
            // Keep first saved draft if polish retry fails
          }
        }
      }

      let promptCount = 0;
      if (wantsPrompts) {
        const sp = extractScenePromptsPayload(payload, sheet.manifest.images);
        if (sp.prompts.length > 0) {
          savePromptPack(db, {
            productId,
            mode: "google_flow",
            flowReferenceImageId: sp.flowReferenceImageId,
            prompts: {
              analysis: sp.analysis,
              flowPrompt: sp.flowPrompt,
              flowTileNumber: sp.flowTileNumber,
              prompts: sp.prompts,
            },
          });
          promptCount = sp.prompts.length;
        }
      }

      sseBus.broadcast({
        type: "product.updated",
        shopId: task.shop_id,
        productId,
        taskId: task.id,
      });

      const aiSec = Math.round((Date.now() - aiStartMs) / 1000);
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);

      if (isFlow) {
        const latest = getTask(db, task.id);
        const copyDoneEvent = {
          stage: "copy",
          status: "done" as const,
          note: `${firstRun.provider} finished in ${aiSec}s${healedCount > 0 ? ` · ${healedCount} auto-fix` : ""}${retried ? " (polished)" : ""}.`,
          metrics: {
            durationSec: aiSec,
            provider: firstRun.provider,
            model: firstRun.model,
            speedProfile: config.speedProfile,
            seoScore: finalScore ?? 0,
            healedCount,
            retried,
          },
        };
        if (latest && (latest.status === "failed" || latest.status === "cancelled")) {
          pushProgress(task.id, {
            status: latest.status,
            stageEvent: copyDoneEvent,
          });
          return null;
        }
        return pushProgress(task.id, {
          status: "processing",
          progressPercent: 45,
          progressMessage: `Copy (${finalScore ?? "—"}/100) + ${promptCount} prompts ready (${aiSec}s). Handing off to Google Flow...`,
          stageEvent: copyDoneEvent,
        });
      }

      pushProgress(task.id, {
        status: "completed",
        progressPercent: 100,
        progressMessage: wantsCopy
          ? `${firstRun.provider} done (${finalScore ?? "—"}/100) in ${elapsedSec}s.`
          : `${promptCount} crisp Flow prompts saved in ${elapsedSec}s.`,
        result: {
          provider: firstRun.provider,
          model: firstRun.model,
          speedProfile: config.speedProfile,
          seoScore: finalScore,
          promptCount,
          healedCount,
          retried,
          durationSec: elapsedSec,
          aiDurationSec: aiSec,
          sheetDurationSec: sheetSec,
        },
        stageEvent: {
          stage: "done",
          status: "done",
          note: `${firstRun.provider} completed in ${elapsedSec}s${healedCount > 0 ? ` · ${healedCount} auto-fix` : ""}.`,
          metrics: {
            durationSec: aiSec,
            provider: firstRun.provider,
            model: firstRun.model,
            speedProfile: config.speedProfile,
            seoScore: finalScore ?? 0,
            healedCount,
            retried,
          },
        },
      });
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!cancelledIds.has(task.id) && !isTaskCancelled(db, task.id)) {
        pushProgress(task.id, {
          status: "failed",
          errorMessage: msg,
          stageEvent: { stage: "error", status: "failed", note: msg },
        });
      }
      return null;
    } finally {
      activeChildren.delete(task.id);
      activeAbortControllers.delete(task.id);
      activeTaskIds.delete(task.id);
      cancelledIds.delete(task.id);
      if (jailDir) safeRmDir(jailDir);
      if (agyConfigDir) safeRmDir(agyConfigDir);
    }
  };

  const runTasks = async (tasks: AgentTask[], serverUrl: string): Promise<void> => {
    const eligible = tasks.filter((t) => Boolean(t.product_id) && AUTO_HANDLED_KINDS.has(t.kind));
    if (eligible.length === 0) return;

    // Phase 3: Parallel Google Flow browser/project warmup while Phase A runs.
    const flowTasks = eligible.filter((t) => t.kind === "scene.flow");
    const preWarmedTaskIds = new Set<string>();
    if (flowTasks.length > 0) {
      let canWarmFlow = false;
      try {
        const st = flowService.getStatus();
        canWarmFlow = Boolean(st.browserFound && st.signedIn);
      } catch {
        canWarmFlow = false;
      }
      if (canWarmFlow) {
        const firstPayload = (flowTasks[0]?.payload ?? {}) as Record<string, unknown>;
        const rawCfg = firstPayload.flowConfig as FlowConfigInput | undefined;
        try {
          const warm = flowService.runFlowTasks({
            tasks: flowTasks,
            flowConfig: rawCfg,
            onlyMissingSlots: Boolean(firstPayload.onlyMissingSlots),
            serverUrl,
            waitForPrompts: true,
          });
          if (warm.started) {
            for (const id of warm.taskIds) preWarmedTaskIds.add(id);
          }
        } catch {
          // Fall back to sequential Flow launch after Phase A finishes.
        }
      }
    }

    const readyFlowTasks: AgentTask[] = [];
    await runPool(eligible, MAX_CONCURRENT_JOBS, async (t) => {
      const flowTask = await runSingleTask(t);
      if (flowTask) readyFlowTasks.push(flowTask);
    });

    const unstartedFlowTasks = readyFlowTasks.filter((t) => !preWarmedTaskIds.has(t.id));
    if (unstartedFlowTasks.length > 0) {
      const flowStatus = flowService.getStatus();
      if (flowStatus.rateLimited) {
        const message =
          flowStatus.rateLimitMessage ||
          "Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying.";
        for (const t of unstartedFlowTasks) {
          pushProgress(t.id, {
            status: "failed",
            progressMessage: "Google Flow rate limit reached — Flow stopped.",
            result: { status: "rate_limited", rateLimited: true, error: message },
            errorMessage: message,
            stageEvent: {
              stage: "flow.rate_limit",
              status: "failed",
              note: message,
              metrics: { rateLimited: true },
            },
          });
        }
      } else {
        const firstPayload = (unstartedFlowTasks[0]?.payload ?? {}) as Record<string, unknown>;
        const rawCfg = firstPayload.flowConfig as FlowConfigInput | undefined;
        flowService.runFlowTasks({
          tasks: unstartedFlowTasks,
          flowConfig: rawCfg,
          onlyMissingSlots: Boolean(firstPayload.onlyMissingSlots),
          serverUrl,
        });
      }
    }
  };

  const close = () => {
    for (const child of activeChildren.values()) {
      killProcessTree(child.pid);
    }
    activeChildren.clear();
    for (const ctrl of activeAbortControllers.values()) {
      ctrl.abort();
    }
    activeAbortControllers.clear();
  };

  return {
    getStatus,
    setEnabled,
    updateConfig,
    testProvider,
    canAutoHandle,
    cancelTask,
    runTasks,
    close,
  };
}
