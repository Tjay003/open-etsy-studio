import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildProductContactSheet,
  claimTask,
  getProductDetail,
  getSetting,
  getTask,
  resolveEffectiveSceneSlots,
  runPool,
  saveDraft,
  savePromptPack,
  setSetting,
  updateTask,
  type AgentTask,
  type AssetStore,
  type StudioDb,
  type TaskKind,
} from "@open-etsy-studio/core";
import {
  buildCombinedCopyAndPromptsPrompt,
  buildCopyOnlyPrompt,
  buildScenePromptsOnlyPrompt,
  buildTileZoomGuidance,
  parseCliJsonOutput,
  type CliShopProfileContext,
} from "./cli-prompts.js";
import {
  AGY_CONFIG_DIR_SUFFIX,
  buildProviderInvocation,
  buildSpawnPlan,
  JOB_INSTRUCTION,
  killProcessTree,
  resolveAgyFastModel,
  resolveExecutable,
  RETRY_INSTRUCTION_SUFFIX,
  type CliProviderName,
} from "./cli-sandbox.js";
import type { FlowConfigInput, FlowService } from "./flow-service.js";
import type { StudioSseBus } from "./sse.js";

const CLI_WORKER_ENABLED_KEY = "local_cli_worker_enabled";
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
  provider: CliProviderName | null;
  binaryPath: string | null;
  model: string | null;
  availableProviders: CliProviderName[];
  activeTaskIds: string[];
}

export interface CliWorkerServiceOptions {
  db: StudioDb;
  assetStore: AssetStore;
  dataDir: string;
  sseBus: StudioSseBus;
  flowService: FlowService;
  executor?: CliCommandExecutor;
  timeoutMs?: number;
}

export interface CliWorkerService {
  getStatus(): CliWorkerStatus;
  setEnabled(enabled: boolean): CliWorkerStatus;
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

function parseEnabledSetting(raw: string | null): boolean {
  if (raw === null || raw === undefined) return true;
  return raw !== "false" && raw !== "0";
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
  const evidence = Array.isArray(payload.evidence) ? payload.evidence : [];
  const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts : [];
  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
  return { title, description, category, tags, evidence, conflicts, warnings };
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
  const cancelledIds = new Set<string>();
  const activeTaskIds = new Set<string>();

  const detectProviders = (): {
    availableProviders: CliProviderName[];
    provider: CliProviderName | null;
    binaryPath: string | null;
  } => {
    if (options.executor) {
      return { availableProviders: ["agy"], provider: "agy", binaryPath: "mock-executor" };
    }
    const availableProviders: CliProviderName[] = [];
    const agyPath = resolveExecutable("agy");
    if (agyPath) availableProviders.push("agy");
    const claudePath = resolveExecutable("claude");
    if (claudePath) availableProviders.push("claude");
    const provider = availableProviders[0] ?? null;
    const binaryPath = provider === "agy" ? agyPath : provider === "claude" ? claudePath : null;
    return { availableProviders, provider, binaryPath };
  };

  const getStatus = (): CliWorkerStatus => {
    const detected = detectProviders();
    const enabled = parseEnabledSetting(getSetting(db, CLI_WORKER_ENABLED_KEY));
    const model =
      detected.provider === "agy" ? resolveAgyFastModel() ?? null : null;
    return {
      available: detected.availableProviders.length > 0,
      enabled,
      provider: detected.provider,
      binaryPath: detected.binaryPath,
      model,
      availableProviders: detected.availableProviders,
      activeTaskIds: [...activeTaskIds],
    };
  };

  const setEnabled = (enabled: boolean): CliWorkerStatus => {
    setSetting(db, CLI_WORKER_ENABLED_KEY, enabled ? "true" : "false");
    return getStatus();
  };

  const AUTO_HANDLED_KINDS = new Set<TaskKind>([
    "copywriting.create",
    "copywriting.tweak",
    "scene.prompts",
    "scene.flow",
  ]);

  const canAutoHandle = (kind: TaskKind): boolean => {
    if (!AUTO_HANDLED_KINDS.has(kind)) return false;
    const st = getStatus();
    return st.available && st.enabled;
  };

  const cancelTask = (taskId: string): boolean => {
    const wasActive = activeTaskIds.has(taskId) || activeChildren.has(taskId);
    if (wasActive) {
      cancelledIds.add(taskId);
      const child = activeChildren.get(taskId);
      if (child?.pid) {
        killProcessTree(child.pid);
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

  const invokeCli = async (
    taskId: string,
    jailDir: string,
    instruction: string,
    providers: CliProviderName[]
  ): Promise<{ provider: CliProviderName; parsed: Record<string, unknown> }> => {
    const agyModel = resolveAgyFastModel();
    const errors: string[] = [];

    for (const provider of providers) {
      if (cancelledIds.has(taskId) || isTaskCancelled(db, taskId)) {
        throw new Error("Task cancelled by user.");
      }
      const inv = buildProviderInvocation(provider, instruction, jailDir, agyModel);
      try {
        const res = await executor(inv.command, inv.args, {
          cwd: jailDir,
          timeoutMs,
          onProcess: (child) => {
            activeChildren.set(taskId, child);
          },
        });
        activeChildren.delete(taskId);
        if (cancelledIds.has(taskId) || isTaskCancelled(db, taskId)) {
          throw new Error("Task cancelled by user.");
        }
        if (res.code !== 0 && !res.stdout.trim()) {
          throw new Error(res.stderr.trim() || `Exited with code ${res.code}`);
        }
        const parsed = parseCliJsonOutput(res.stdout);
        return { provider, parsed };
      } catch (err) {
        activeChildren.delete(taskId);
        if (cancelledIds.has(taskId) || isTaskCancelled(db, taskId)) {
          throw new Error("Task cancelled by user.");
        }
        errors.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    throw new Error(`All CLI providers failed. ${errors.join(" | ")}`);
  };

  const runSingleTask = async (task: AgentTask): Promise<AgentTask | null> => {
    if (!task.product_id) return null;
    if (cancelledIds.has(task.id) || isTaskCancelled(db, task.id)) return null;

    const detected = detectProviders();
    if (detected.availableProviders.length === 0) {
      pushProgress(task.id, {
        status: "failed",
        errorMessage: "No local agy or claude CLI found on PATH.",
        stageEvent: { stage: "error", status: "failed", note: "CLI binary not found." },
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

      pushProgress(task.id, {
        status: "processing",
        progressPercent: 15,
        progressMessage: `Building contact sheet & launching 1-shot ${detected.provider}...`,
        stageEvent: {
          stage: "inspect",
          status: "started",
          note: `Preparing contact sheet + zoomed tiles for 1-shot ${detected.provider}.`,
        },
      });

      const sheet = await buildProductContactSheet(db, productId, { assetStore, dataDir });

      // Prepare locked temp job folder + sibling empty agy config dir
      const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-cli-job-"));
      jailDir = fs.realpathSync.native(rawDir);
      agyConfigDir = `${jailDir}${AGY_CONFIG_DIR_SUFFIX}`;
      fs.mkdirSync(agyConfigDir, { mode: 0o700, recursive: true });

      fs.copyFileSync(sheet.absolutePath, path.join(jailDir, "contact-sheet.jpg"));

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

      const shopSlots = resolveEffectiveSceneSlots(detail.shop.scene_slots);
      const shopProfile = buildShopContext(detail.shop as unknown as Record<string, unknown>);
      const tileZoomGuidance = buildTileZoomGuidance({
        tileCount: sheet.manifest.images.length,
        pinnedSizingTiles,
        tileExtMap,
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
        progressPercent: 30,
        progressMessage: `Running 1-shot ${detected.provider} copy & prompt analysis...`,
        stageEvent: {
          stage: "copy",
          status: "started",
          note: `Running 1-shot ${detected.provider} on contact-sheet.jpg.`,
        },
      });

      const firstRun = await invokeCli(
        task.id,
        jailDir,
        JOB_INSTRUCTION,
        detected.availableProviders
      );
      let payload = firstRun.parsed;

      const wantsCopy = isCopyOnly || isFlow || Boolean(task.payload?.includeCopywriting);
      const wantsPrompts = isPromptsOnly || isFlow;

      let finalScore: number | null = null;
      let retried = false;

      if (wantsCopy && (payload.listing || typeof payload.title === "string")) {
        let draftData = extractCopyDraft(payload);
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
            const secondRun = await invokeCli(
              task.id,
              jailDir,
              `${JOB_INSTRUCTION}${RETRY_INSTRUCTION_SUFFIX}`,
              [firstRun.provider]
            );
            payload = secondRun.parsed;
            draftData = extractCopyDraft(payload);
            if (draftData.title && draftData.description) {
              evalResult = saveDraft(db, {
                productId,
                title: draftData.title,
                description: draftData.description,
                category: draftData.category,
                tags: draftData.tags,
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

      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);

      if (isFlow) {
        return pushProgress(task.id, {
          status: "processing",
          progressPercent: 45,
          progressMessage: `1-shot copy (${finalScore ?? "—"}/100) + ${promptCount} prompts ready (${elapsedSec}s). Launching Google Flow...`,
          stageEvent: {
            stage: "copy",
            status: "done",
            note: `1-shot ${firstRun.provider} finished in ${elapsedSec}s${retried ? " (polished)" : ""}.`,
          },
        });
      }

      pushProgress(task.id, {
        status: "completed",
        progressPercent: 100,
        progressMessage: wantsCopy
          ? `1-shot ${firstRun.provider} done (${finalScore ?? "—"}/100) in ${elapsedSec}s.`
          : `${promptCount} crisp Flow prompts saved in ${elapsedSec}s.`,
        result: {
          provider: firstRun.provider,
          seoScore: finalScore,
          promptCount,
          retried,
          durationSec: elapsedSec,
        },
        stageEvent: {
          stage: "done",
          status: "done",
          note: `1-shot ${firstRun.provider} completed in ${elapsedSec}s.`,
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
      activeTaskIds.delete(task.id);
      cancelledIds.delete(task.id);
      if (jailDir) safeRmDir(jailDir);
      if (agyConfigDir) safeRmDir(agyConfigDir);
    }
  };

  const runTasks = async (tasks: AgentTask[], serverUrl: string): Promise<void> => {
    const eligible = tasks.filter((t) => Boolean(t.product_id) && AUTO_HANDLED_KINDS.has(t.kind));
    if (eligible.length === 0) return;

    const readyFlowTasks: AgentTask[] = [];
    await runPool(eligible, MAX_CONCURRENT_JOBS, async (t) => {
      const flowTask = await runSingleTask(t);
      if (flowTask) readyFlowTasks.push(flowTask);
    });

    if (readyFlowTasks.length > 0) {
      const firstPayload = (readyFlowTasks[0]?.payload ?? {}) as Record<string, unknown>;
      const rawCfg = firstPayload.flowConfig as FlowConfigInput | undefined;
      flowService.runFlowTasks({
        tasks: readyFlowTasks,
        flowConfig: rawCfg,
        onlyMissingSlots: Boolean(firstPayload.onlyMissingSlots),
        serverUrl,
      });
    }
  };

  const close = () => {
    for (const child of activeChildren.values()) {
      killProcessTree(child.pid);
    }
    activeChildren.clear();
  };

  return {
    getStatus,
    setEnabled,
    canAutoHandle,
    cancelTask,
    runTasks,
    close,
  };
}
