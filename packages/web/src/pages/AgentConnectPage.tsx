import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Bot,
  Check,
  Chrome,
  Copy,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Sparkles,
  Terminal,
} from "lucide-react";
import { studioApi } from "../lib/api";
import { buildLiveBridgeCommand, buildMcpConfigJson } from "../lib/prompts";
import type {
  FlowBrowserPreference,
  FlowStatusInfo,
  ImageScanMode,
  StorageConfigInfo,
  StorageInspection,
  StudioStatus,
  WorkerConfigPatch,
  WorkerMode,
  WorkerSpeedProfile,
  WorkerStatusInfo,
} from "../lib/types";

export interface AgentConnectPageProps {
  status: StudioStatus;
  onStatusRefresh: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

const CLI_EXAMPLES = `node packages/mcp/dist/cli.js list
node packages/mcp/dist/cli.js studio_status '{"agentName":"CLI Agent"}'
node packages/mcp/dist/cli.js wait --agent "Antigravity" --capabilities vision,image_gen
node packages/mcp/dist/cli.js studio_tasks_list '{"status":"queued"}'
node packages/mcp/dist/cli.js studio_product_build_contact_sheet '{"productId":"<productId>"}'
node packages/mcp/dist/cli.js studio_draft_save '{"productId":"<productId>","title":"...","description":"...","tags":["..."],"category":"..."}'
node packages/mcp/dist/cli.js studio_scene_import_and_scrub '{"productId":"<productId>","scenes":[{"filePath":"./clean-hero.png","presetKey":"hero","prompt":"...","approved":true}]}'`;

export function AgentConnectPage({
  status,
  onStatusRefresh,
  onToast,
}: AgentConnectPageProps) {
  const [clientTab, setClientTab] = useState<"antigravity" | "claude" | "cursor" | "codex">(
    "antigravity",
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [storage, setStorage] = useState<StorageConfigInfo | null>(null);
  const [dataDirInput, setDataDirInput] = useState(status.dataDir);
  const [exportDirInput, setExportDirInput] = useState(status.exportDir ?? "");
  const [migrationMode, setMigrationMode] = useState<"copy" | "move" | "switch">("copy");
  const [inspection, setInspection] = useState<StorageInspection | null>(null);
  const [checkingPath, setCheckingPath] = useState(false);
  const [pickingField, setPickingField] = useState<"data" | "export" | null>(null);
  const [savingDataDir, setSavingDataDir] = useState(false);
  const [savingExportDir, setSavingExportDir] = useState(false);
  const [flowStatus, setFlowStatus] = useState<FlowStatusInfo | null>(null);
  const [launchingFlow, setLaunchingFlow] = useState(false);
  const [verifyingFlow, setVerifyingFlow] = useState(false);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusInfo | null>(null);
  const [savingWorker, setSavingWorker] = useState(false);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestNote, setWorkerTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [showApiConfig, setShowApiConfig] = useState(false);
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [geminiModelInput, setGeminiModelInput] = useState("");
  const [anthropicKeyInput, setAnthropicKeyInput] = useState("");
  const [anthropicModelInput, setAnthropicModelInput] = useState("");
  const [openaiBaseUrlInput, setOpenaiBaseUrlInput] = useState("");
  const [openaiKeyInput, setOpenaiKeyInput] = useState("");
  const [openaiModelInput, setOpenaiModelInput] = useState("");

  useEffect(() => {
    studioApi
      .getFlowStatus()
      .then((info) => setFlowStatus(info))
      .catch(() => setFlowStatus(null));
    studioApi
      .getWorkerStatus()
      .then((info) => {
        setWorkerStatus(info);
        setGeminiModelInput(info.config.directApi.geminiModel);
        setAnthropicModelInput(info.config.directApi.anthropicModel);
        setOpenaiBaseUrlInput(info.config.directApi.openaiBaseUrl);
        setOpenaiModelInput(info.config.directApi.openaiModel);
      })
      .catch(() => setWorkerStatus(null));
  }, []);

  const applyWorkerPatch = async (patch: WorkerConfigPatch, toastTitle: string) => {
    setSavingWorker(true);
    try {
      const next = await studioApi.updateWorkerConfig(patch);
      setWorkerStatus(next);
      setGeminiModelInput(next.config.directApi.geminiModel);
      setAnthropicModelInput(next.config.directApi.anthropicModel);
      setOpenaiBaseUrlInput(next.config.directApi.openaiBaseUrl);
      setOpenaiModelInput(next.config.directApi.openaiModel);
      onToast({ tone: "ok", title: toastTitle });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save AI engine settings",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingWorker(false);
    }
  };

  const handleTestWorker = async (providerId?: string) => {
    setTestingWorker(true);
    setWorkerTestNote(null);
    try {
      const res = await studioApi.testWorkerProvider(providerId);
      setWorkerTestNote({ ok: res.ok, text: `${res.message}` });
      onToast({
        tone: res.ok ? "ok" : "error",
        title: res.ok ? "Provider connection verified" : "Provider test failed",
        detail: res.message,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Test failed";
      setWorkerTestNote({ ok: false, text: msg });
      onToast({ tone: "error", title: "Provider test failed", detail: msg });
    } finally {
      setTestingWorker(false);
    }
  };

  useEffect(() => {
    if (!flowStatus?.loginInProgress) return;
    const timer = window.setInterval(() => {
      studioApi
        .getFlowStatus()
        .then((info) => setFlowStatus(info))
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [flowStatus?.loginInProgress]);

  const handleVerifyFlowAuth = async () => {
    setVerifyingFlow(true);
    try {
      const next = await studioApi.verifyFlowAuth();
      setFlowStatus(next);
      onToast({
        tone: next.signedIn ? "ok" : "info",
        title: next.signedIn ? "Google Flow session verified" : "Google Flow not signed in",
        detail: next.lastLoginError ?? undefined,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not verify Google Flow session",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setVerifyingFlow(false);
    }
  };

  const handleChangeFlowBrowser = async (nextPref: FlowBrowserPreference) => {
    try {
      const next = await studioApi.setFlowBrowser(nextPref);
      setFlowStatus(next);
      onToast({
        tone: "ok",
        title: "Google Flow browser updated",
        detail: next.browserName ? `Using ${next.browserName}.` : undefined,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not switch Google Flow browser",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleLaunchFlowLogin = async () => {
    setLaunchingFlow(true);
    try {
      const next = await studioApi.launchFlowLogin();
      setFlowStatus(next);
      onToast({
        tone: "ok",
        title: "Google Flow sign-in window opened",
        detail: next.browserName ? `Opened with ${next.browserName}.` : undefined,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not open Google Flow sign-in window",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLaunchingFlow(false);
    }
  };

  useEffect(() => {
    studioApi
      .getStorageConfig()
      .then((info) => {
        setStorage(info);
        setDataDirInput(info.dataDir);
        setExportDirInput(info.exportDir ?? "");
        setInspection(info.inspection);
      })
      .catch(() => {
        // Ignore if offline
      });
  }, [status.dataDir, status.exportDir]);

  const repoRoot = status.repoRoot || storage?.repoRoot || "/path/to/open-etsy-studio";
  const configPath = status.configPath || storage?.configPath || "~/.open-etsy-studio/config.json";
  const bridgeCmd = buildLiveBridgeCommand(repoRoot, status.dataDir);
  const snippet = buildMcpConfigJson(repoRoot, clientTab);
  const primaryListener = status.agentListeners?.[0] ?? null;
  const displayCapabilities =
    primaryListener?.capabilities ?? status.agentHeartbeat?.capabilities ?? [];

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
      onToast({ tone: "ok", title: "Copied to clipboard" });
    } catch {
      onToast({ tone: "error", title: "Clipboard blocked" });
    }
  };

  const handleInspect = async (target: string) => {
    if (!target.trim()) return;
    setCheckingPath(true);
    try {
      const res = await studioApi.inspectStorageFolder(target.trim());
      setInspection(res.inspection);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not inspect folder",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCheckingPath(false);
    }
  };

  const handleBrowse = async (field: "data" | "export") => {
    setPickingField(field);
    try {
      const initial = field === "data" ? dataDirInput : exportDirInput;
      const res = await studioApi.pickFolder(initial || undefined);
      if (!res.supported) {
        onToast({
          tone: "info",
          title: "Folder picker unavailable",
          detail: "Type or paste the folder path directly.",
        });
        return;
      }
      if (!res.cancelled && res.path) {
        if (field === "data") {
          setDataDirInput(res.path);
          void handleInspect(res.path);
        } else {
          setExportDirInput(res.path);
        }
      }
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Folder picker failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPickingField(null);
    }
  };

  const handleApplyDataDir = async () => {
    setSavingDataDir(true);
    try {
      const res = await studioApi.updateStorageConfig({
        dataDir: dataDirInput.trim() || null,
        mode: migrationMode,
      });
      setStorage(res);
      setDataDirInput(res.dataDir);
      setInspection(res.inspection);
      await onStatusRefresh();
      onToast({
        tone: "ok",
        title: res.swapped ? "Data folder switched live!" : "Data folder config saved",
        detail: res.dataDir,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not switch data folder",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingDataDir(false);
    }
  };

  const handleSaveExportDir = async (clear = false) => {
    setSavingExportDir(true);
    try {
      const res = await studioApi.updateStorageConfig({
        exportDir: clear ? null : exportDirInput.trim() || null,
      });
      setStorage(res);
      setExportDirInput(res.exportDir ?? "");
      await onStatusRefresh();
      onToast({
        tone: "ok",
        title: clear ? "Direct export folder cleared" : "Direct export folder saved",
        detail: res.exportDir ?? "Browser ZIP download only.",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save export folder",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingExportDir(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Agent &amp; Storage</p>
          <h1 className="font-display text-2xl font-bold text-ink">
            Connect Your AI Agent &amp; PC Folders
          </h1>
          <p className="mt-1 text-sm text-muted">
            Zero API keys required. Choose where Studio stores your database and exports on your PC,
            and copy ready-to-paste MCP commands using your real local paths.
          </p>
        </div>
        <Link to="/setup" className="btn-secondary min-h-[38px] text-xs">
          <RefreshCw size={13} aria-hidden="true" />
          <span>Re-open Setup Wizard</span>
        </Link>
      </header>

      {/* Live Agent Status */}
      <section className="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex h-11 w-11 items-center justify-center rounded-control border-2 border-line ${
              status.agentListening || status.agentConnected
                ? "bg-ok-bg text-ok-fg"
                : "bg-bg-2 text-muted"
            }`}
          >
            <Bot size={20} aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  status.agentListening
                    ? "bg-live animate-pulse"
                    : status.agentConnected
                      ? "bg-live"
                      : "bg-muted"
                }`}
              />
              <h2 className="font-display text-base font-bold text-ink">
                {status.agentListening
                  ? "Live Session Listening"
                  : status.agentConnected
                    ? "Agent Connected"
                    : "Waiting for Agent Heartbeat"}
              </h2>
              {(primaryListener?.agentName || status.agentHeartbeat?.agentName) && (
                <span className="chip border-line bg-bg-2 text-[11px] text-ink">
                  {primaryListener?.agentName ?? status.agentHeartbeat?.agentName}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted">
              {status.agentListening
                ? "Browser clicks wake your live agent session immediately via /api/agent/wait."
                : status.lastAgentHeartbeat
                  ? `Last seen: ${new Date(status.lastAgentHeartbeat).toLocaleString()}`
                  : "Run studio_status or start Live Session Mode below to connect."}
            </p>
            {displayCapabilities.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {displayCapabilities.map((cap) => (
                  <span
                    key={cap}
                    className="rounded-full border border-hair bg-bg px-2 py-0.5 font-mono text-[10px] font-semibold text-ink"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
          <div className="rounded-control border border-hair bg-bg px-3 py-1.5">
            <div className="font-bold text-ink">{status.stats.products}</div>
            <div className="text-[10px] text-muted">products</div>
          </div>
          <div className="rounded-control border border-hair bg-bg px-3 py-1.5">
            <div className="font-bold text-ink">{status.stats.drafts}</div>
            <div className="text-[10px] text-muted">drafts</div>
          </div>
          <div className="rounded-control border border-hair bg-bg px-3 py-1.5">
            <div className="font-bold text-ink">
              {(status.stats.processingTasks ?? 0) + status.stats.queuedTasks}
            </div>
            <div className="text-[10px] text-muted">active/queued</div>
          </div>
        </div>
      </section>

      {/* AI Copy & Prompt Engine */}
      {workerStatus && (
        <section className="card space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="mono-head">AI Copy &amp; Prompt Engine</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-bold text-ink">
                  Universal Multi-Provider Worker
                </h2>
                <span
                  className={`chip text-[10px] ${
                    workerStatus.enabled && workerStatus.provider
                      ? "border-line bg-ok-bg text-ok-fg"
                      : "border-hair bg-bg-2 text-muted"
                  }`}
                >
                  {workerStatus.enabled && workerStatus.provider
                    ? `${workerStatus.provider}${workerStatus.model ? ` · ${workerStatus.model}` : ""}`
                    : "MCP Bridge Only"}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted">
                Works with local CLIs ($0 extra API), direct multimodal APIs (3–8s), local Ollama,
                or MCP Bridge. Automatic failover moves to the next ready provider if one fails.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={testingWorker}
                onClick={() => void handleTestWorker()}
                className="btn-secondary min-h-[34px] px-3 text-xs disabled:opacity-60"
              >
                {testingWorker ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={13} aria-hidden="true" />
                )}
                <span>Test Active</span>
              </button>
              <button
                type="button"
                disabled={savingWorker}
                onClick={() =>
                  void applyWorkerPatch(
                    { enabled: !workerStatus.enabled },
                    workerStatus.enabled ? "Switched to MCP Bridge Only" : "Auto-Worker enabled",
                  )
                }
                className={`min-h-[34px] rounded-control border-2 border-line px-3 text-xs font-bold shadow-hard-xs transition-colors ${
                  workerStatus.enabled
                    ? "bg-accent text-white"
                    : "bg-bg-2 text-ink"
                }`}
              >
                {workerStatus.enabled ? "Auto-Worker ON" : "Auto-Worker OFF"}
              </button>
            </div>
          </div>

          {workerTestNote && (
            <div
              className={`rounded-control border px-3 py-2 font-mono text-[11px] ${
                workerTestNote.ok
                  ? "border-ok-fg/40 bg-ok-bg text-ok-fg"
                  : "border-danger-fg/40 bg-danger-bg text-danger-fg"
              }`}
            >
              {workerTestNote.text}
            </div>
          )}

          {/* Speed Profile & Image Scan Mode */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-control border border-hair bg-bg p-3">
              <div className="mb-2 font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
                Speed Profile
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "fast", label: "Fast (Low)" },
                    { id: "balanced", label: "Balanced" },
                    { id: "thorough", label: "Max Quality" },
                  ] as Array<{ id: WorkerSpeedProfile; label: string }>
                ).map((opt) => {
                  const active = workerStatus.config.speedProfile === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={savingWorker}
                      onClick={() =>
                        void applyWorkerPatch(
                          { speedProfile: opt.id },
                          `Speed set to ${opt.label}`,
                        )
                      }
                      className={`rounded-control border px-2.5 py-1.5 text-xs font-bold transition-colors ${
                        active
                          ? "border-line bg-ink text-card shadow-hard-xs"
                          : "border-hair bg-card text-muted hover:border-line hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-control border border-hair bg-bg p-3">
              <div className="mb-2 font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
                Image Scan Mode
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "adaptive_plus_detail", label: "Adaptive + Detail" },
                    { id: "adaptive", label: "Adaptive Sheet" },
                    { id: "full_zoom", label: "Full Tile Zoom" },
                  ] as Array<{ id: ImageScanMode; label: string }>
                ).map((opt) => {
                  const active = workerStatus.config.imageScanMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={savingWorker}
                      onClick={() =>
                        void applyWorkerPatch(
                          { imageScanMode: opt.id },
                          `Image scan set to ${opt.label}`,
                        )
                      }
                      className={`rounded-control border px-2.5 py-1.5 text-xs font-bold transition-colors ${
                        active
                          ? "border-line bg-ink text-card shadow-hard-xs"
                          : "border-hair bg-card text-muted hover:border-line hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Provider Selector Grid */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
                Active Provider Mode
              </span>
              <button
                type="button"
                onClick={() => setShowApiConfig((v) => !v)}
                className="font-mono text-[11px] font-bold text-accent-text hover:underline"
              >
                {showApiConfig ? "Hide API / Ollama Setup" : "Configure Direct API / Ollama"}
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {(
                [
                  {
                    id: "auto" as WorkerMode,
                    name: "Auto (Smart Failover)",
                    detail: "Fastest ready API or local CLI",
                    badge: `${workerStatus.availableProviders.length} ready`,
                    ready: workerStatus.availableProviders.length > 0,
                  },
                  ...workerStatus.providers.map((p) => ({
                    id: p.id as WorkerMode,
                    name: p.name,
                    detail: p.detail,
                    badge: p.tier === "cli" ? (p.available ? "Installed" : "Missing") : p.available ? "Ready" : "Setup",
                    ready: p.available,
                  })),
                  {
                    id: "mcp_only" as WorkerMode,
                    name: "MCP Bridge Only",
                    detail: "Queue tasks for IDE/chat agents",
                    badge: "Manual",
                    ready: true,
                  },
                ]
              ).map((item) => {
                const selected = workerStatus.config.mode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={savingWorker}
                    onClick={() => {
                      if (
                        item.id === "gemini_api" ||
                        item.id === "openai_compatible" ||
                        item.id === "anthropic_api"
                      ) {
                        setShowApiConfig(true);
                      }
                      void applyWorkerPatch({ mode: item.id }, `Provider mode: ${item.name}`);
                    }}
                    className={`rounded-control border-2 p-2.5 text-left transition-transform hover:-translate-y-0.5 ${
                      selected
                        ? "border-accent bg-[#FFF7F2] shadow-hard-xs"
                        : "border-hair bg-card hover:border-line"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-display text-xs font-bold text-ink">
                        {item.name}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase ${
                          item.ready
                            ? "border-ok-fg/30 bg-ok-bg text-ok-fg"
                            : "border-hair bg-bg-2 text-muted"
                        }`}
                      >
                        {item.badge}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[11px] text-muted">{item.detail}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Direct API / Local Ollama Config Drawer */}
          {showApiConfig && (
            <div className="space-y-3 rounded-control border-2 border-line bg-bg p-4 shadow-hard-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-ink">
                  Direct Multimodal API / Local Ollama (Optional — 3–8s)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenaiBaseUrlInput("http://127.0.0.1:11434/v1");
                      setOpenaiModelInput("qwen2.5vl:7b");
                    }}
                    className="rounded border border-hair bg-card px-2 py-0.5 font-mono text-[10px] font-bold text-ink hover:border-line"
                  >
                    Ollama ($0 Local)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenaiBaseUrlInput("http://127.0.0.1:1234/v1");
                      setOpenaiModelInput("qwen2.5-vl-7b-instruct");
                    }}
                    className="rounded border border-hair bg-card px-2 py-0.5 font-mono text-[10px] font-bold text-ink hover:border-line"
                  >
                    LM Studio
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenaiBaseUrlInput("https://openrouter.ai/api/v1");
                      setOpenaiModelInput("google/gemini-2.5-flash");
                    }}
                    className="rounded border border-hair bg-card px-2 py-0.5 font-mono text-[10px] font-bold text-ink hover:border-line"
                  >
                    OpenRouter
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenaiBaseUrlInput("https://api.openai.com/v1");
                      setOpenaiModelInput("gpt-4.1-mini");
                    }}
                    className="rounded border border-hair bg-card px-2 py-0.5 font-mono text-[10px] font-bold text-ink hover:border-line"
                  >
                    OpenAI
                  </button>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                {/* Gemini API */}
                <div className="space-y-1.5 rounded-control border border-hair bg-card p-3">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-display text-xs font-bold text-ink">Gemini API</span>
                    {workerStatus.config.directApi.hasGeminiApiKey && (
                      <span className="font-mono text-[10px] font-bold text-ok-fg">Key saved ✓</span>
                    )}
                  </div>
                  <input
                    type="password"
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                    placeholder={
                      workerStatus.config.directApi.hasGeminiApiKey
                        ? "Leave blank to keep key"
                        : "AIza..."
                    }
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <input
                    type="text"
                    value={geminiModelInput}
                    onChange={(e) => setGeminiModelInput(e.target.value)}
                    placeholder="gemini-2.5-flash"
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <div className="flex gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleTestWorker("gemini_api")}
                      className="btn-secondary min-h-[28px] flex-1 px-2 text-[11px]"
                    >
                      Test
                    </button>
                    {workerStatus.config.directApi.hasGeminiApiKey && (
                      <button
                        type="button"
                        onClick={() =>
                          void applyWorkerPatch(
                            { directApi: { clearGeminiApiKey: true } },
                            "Gemini key cleared",
                          )
                        }
                        className="rounded-control border border-hair bg-bg-2 px-2 py-1 text-[11px] font-bold text-muted hover:text-danger-fg"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* OpenAI / OpenRouter / Ollama */}
                <div className="space-y-1.5 rounded-control border border-hair bg-card p-3">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-display text-xs font-bold text-ink">
                      OpenAI / Ollama
                    </span>
                    {workerStatus.config.directApi.hasOpenaiApiKey && (
                      <span className="font-mono text-[10px] font-bold text-ok-fg">Key saved ✓</span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={openaiBaseUrlInput}
                    onChange={(e) => setOpenaiBaseUrlInput(e.target.value)}
                    placeholder="https://openrouter.ai/api/v1"
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <input
                    type="password"
                    value={openaiKeyInput}
                    onChange={(e) => setOpenaiKeyInput(e.target.value)}
                    placeholder="API key (blank for Ollama)"
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <input
                    type="text"
                    value={openaiModelInput}
                    onChange={(e) => setOpenaiModelInput(e.target.value)}
                    placeholder="google/gemini-2.5-flash"
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <div className="flex gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleTestWorker("openai_compatible")}
                      className="btn-secondary min-h-[28px] flex-1 px-2 text-[11px]"
                    >
                      Test
                    </button>
                    {workerStatus.config.directApi.hasOpenaiApiKey && (
                      <button
                        type="button"
                        onClick={() =>
                          void applyWorkerPatch(
                            { directApi: { clearOpenaiApiKey: true } },
                            "API key cleared",
                          )
                        }
                        className="rounded-control border border-hair bg-bg-2 px-2 py-1 text-[11px] font-bold text-muted hover:text-danger-fg"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Anthropic API */}
                <div className="space-y-1.5 rounded-control border border-hair bg-card p-3">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-display text-xs font-bold text-ink">Anthropic API</span>
                    {workerStatus.config.directApi.hasAnthropicApiKey && (
                      <span className="font-mono text-[10px] font-bold text-ok-fg">Key saved ✓</span>
                    )}
                  </div>
                  <input
                    type="password"
                    value={anthropicKeyInput}
                    onChange={(e) => setAnthropicKeyInput(e.target.value)}
                    placeholder={
                      workerStatus.config.directApi.hasAnthropicApiKey
                        ? "Leave blank to keep key"
                        : "sk-ant-..."
                    }
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <input
                    type="text"
                    value={anthropicModelInput}
                    onChange={(e) => setAnthropicModelInput(e.target.value)}
                    placeholder="claude-haiku-4-5"
                    className="w-full rounded-control border border-hair bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink"
                  />
                  <div className="flex gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleTestWorker("anthropic_api")}
                      className="btn-secondary min-h-[28px] flex-1 px-2 text-[11px]"
                    >
                      Test
                    </button>
                    {workerStatus.config.directApi.hasAnthropicApiKey && (
                      <button
                        type="button"
                        onClick={() =>
                          void applyWorkerPatch(
                            { directApi: { clearAnthropicApiKey: true } },
                            "Anthropic key cleared",
                          )
                        }
                        className="rounded-control border border-hair bg-bg-2 px-2 py-1 text-[11px] font-bold text-muted hover:text-danger-fg"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={savingWorker}
                  onClick={() => {
                    void applyWorkerPatch(
                      {
                        directApi: {
                          ...(geminiKeyInput.trim() ? { geminiApiKey: geminiKeyInput.trim() } : {}),
                          geminiModel: geminiModelInput.trim(),
                          ...(anthropicKeyInput.trim()
                            ? { anthropicApiKey: anthropicKeyInput.trim() }
                            : {}),
                          anthropicModel: anthropicModelInput.trim(),
                          openaiBaseUrl: openaiBaseUrlInput.trim(),
                          ...(openaiKeyInput.trim() ? { openaiApiKey: openaiKeyInput.trim() } : {}),
                          openaiModel: openaiModelInput.trim(),
                        },
                      },
                      "Provider API settings saved",
                    );
                    setGeminiKeyInput("");
                    setAnthropicKeyInput("");
                    setOpenaiKeyInput("");
                  }}
                  className="btn-primary min-h-[34px] px-4 text-xs"
                >
                  Save Provider Settings
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Google Flow Status Bar */}
      <section className="card space-y-2 px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {flowStatus?.signedIn ? (
              <span className="chip border-line bg-ok-bg text-ok-fg">
                <Sparkles size={12} aria-hidden="true" />
                <span>Google Flow Ready</span>
              </span>
            ) : (
              <span className="chip border-hair bg-bg-2 text-muted">
                <span>
                  {flowStatus ? "Google Flow not signed in" : "Google Flow status unavailable"}
                </span>
              </span>
            )}
            {flowStatus?.loginInProgress && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent-text">
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                <span>Sign in in that window, then close it to confirm…</span>
              </span>
            )}
            {flowStatus?.availableBrowsers && flowStatus.availableBrowsers.length > 0 && (
              <select
                aria-label="Google Flow browser"
                value={flowStatus.browserPreference ?? "auto"}
                onChange={(e) => void handleChangeFlowBrowser(e.target.value as FlowBrowserPreference)}
                className="min-h-[32px] rounded-control border border-line bg-card px-2.5 text-xs font-semibold text-ink"
              >
                <option value="auto">
                  {(() => {
                    const def = flowStatus.availableBrowsers?.find((b) => b.isSystemDefault);
                    return def ? `Default (${def.name})` : "Auto (System default)";
                  })()}
                </option>
                {flowStatus.availableBrowsers.map((b) => (
                  <option key={b.id} value={b.id} disabled={!b.installed}>
                    {b.name}{b.installed ? "" : " (not installed)"}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://flow.google.com/"
              target="_blank"
              rel="noreferrer"
              className="btn-secondary min-h-[34px] px-3 text-xs"
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>Open Flow Tab</span>
            </a>
            {flowStatus?.profileInitialized && !flowStatus?.loginInProgress && (
              <button
                type="button"
                disabled={verifyingFlow}
                onClick={() => void handleVerifyFlowAuth()}
                className="btn-secondary min-h-[34px] px-3 text-xs disabled:opacity-60"
              >
                {verifyingFlow ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={13} aria-hidden="true" />
                )}
                <span>Check Session</span>
              </button>
            )}
            <button
              type="button"
              disabled={launchingFlow || Boolean(flowStatus?.loginInProgress)}
              onClick={() => void handleLaunchFlowLogin()}
              className="btn-secondary min-h-[34px] px-3 text-xs disabled:opacity-60"
            >
              {launchingFlow || flowStatus?.loginInProgress ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={13} aria-hidden="true" />
              )}
              <span>{flowStatus?.signedIn ? "Reconnect Flow" : "Connect Google Flow"}</span>
            </button>
          </div>
        </div>
        {!flowStatus?.signedIn && flowStatus?.lastLoginError && (
          <p className="text-xs font-medium text-danger-fg">{flowStatus.lastLoginError}</p>
        )}
        {flowStatus?.rateLimited && flowStatus.rateLimitMessage && (
          <div
            role="alert"
            className="flex flex-wrap items-start justify-between gap-2 rounded-control border border-[#B45309] bg-warn-bg px-3 py-2.5 text-xs text-warn-fg"
          >
            <p className="font-medium leading-snug">{flowStatus.rateLimitMessage}</p>
            <button
              type="button"
              onClick={() => {
                void studioApi
                  .clearFlowRateLimit()
                  .then((next) => setFlowStatus(next))
                  .catch(() => {});
              }}
              className="btn-secondary min-h-[28px] px-2.5 text-[11px]"
            >
              Dismiss
            </button>
          </div>
        )}
      </section>

      {/* Local Storage & Folders Configuration */}
      <section className="card space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive size={18} className="text-accent-text" aria-hidden="true" />
            <div>
              <h2 className="font-display text-base font-bold text-ink">
                Local Storage &amp; Processing Folders
              </h2>
              <p className="text-xs text-muted">
                Saved in <code className="font-mono text-ink">{configPath}</code> — shared
                automatically across Server, Bridge, CLI, and MCP.
              </p>
            </div>
          </div>
          <span className="chip border-hair bg-bg-2 font-mono text-[10px]">
            source: {storage?.dataDirSource ?? status.dataDirSource ?? "default"}
          </span>
        </div>

        {/* Data & Processing Folder */}
        <div className="space-y-2.5 rounded-control border border-hair bg-bg p-4">
          <label htmlFor="storage-data-dir" className="label">
            Data &amp; Processing Folder (studio.db, raw photos, contact sheets, clean scenes)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="storage-data-dir"
              value={dataDirInput}
              onChange={(e) => setDataDirInput(e.target.value)}
              placeholder="e.g. D:\EtsyStudio"
              className="input min-h-[38px] flex-1 font-mono text-xs"
            />
            <button
              type="button"
              disabled={pickingField !== null}
              onClick={() => void handleBrowse("data")}
              className="btn-secondary min-h-[38px] text-xs"
            >
              {pickingField === "data" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <FolderOpen size={13} />
              )}
              <span>Browse…</span>
            </button>
            <button
              type="button"
              disabled={checkingPath}
              onClick={() => void handleInspect(dataDirInput)}
              className="btn-secondary min-h-[38px] text-xs"
            >
              {checkingPath ? "Checking…" : "Inspect"}
            </button>
          </div>

          {inspection && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span
                className={`chip border-line ${
                  inspection.writable ? "bg-ok-bg text-ok-fg" : "bg-danger-bg text-danger-fg"
                }`}
              >
                {inspection.writable ? "Writable" : "Not writable"}
              </span>
              <span className="chip border-hair bg-card text-ink">
                {inspection.hasStudioDb ? "Existing studio.db found" : "New / empty folder"}
              </span>
              {inspection.hasAssetsDir && (
                <span className="chip border-hair bg-card text-muted">
                  {inspection.assetFileCount} asset file(s)
                </span>
              )}
              {inspection.error && (
                <span className="font-semibold text-danger-fg">{inspection.error}</span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <select
              value={migrationMode}
              onChange={(e) => setMigrationMode(e.target.value as "copy" | "move" | "switch")}
              aria-label="Folder switch mode"
              className="h-9 rounded-control border border-line bg-card px-2.5 text-xs font-semibold text-ink"
            >
              <option value="copy">Copy current data to new folder (safe)</option>
              <option value="move">Move current data to new folder</option>
              <option value="switch">Switch / Open existing folder (no copy)</option>
            </select>
            <button
              type="button"
              disabled={savingDataDir}
              onClick={() => void handleApplyDataDir()}
              className="btn-primary min-h-[36px] text-xs"
            >
              {savingDataDir ? <Loader2 size={13} className="animate-spin" /> : null}
              <span>Apply Data Folder</span>
            </button>
          </div>
        </div>

        {/* Optional Direct Export Folder */}
        <div className="space-y-2.5 rounded-control border border-hair bg-bg p-4">
          <label htmlFor="storage-export-dir" className="label">
            Direct Export Folder (Optional — save clean listing folders &amp; ZIPs straight to PC)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="storage-export-dir"
              value={exportDirInput}
              onChange={(e) => setExportDirInput(e.target.value)}
              placeholder="e.g. D:\EtsyExports (leave blank for browser ZIP only)"
              className="input min-h-[38px] flex-1 font-mono text-xs"
            />
            <button
              type="button"
              disabled={pickingField !== null}
              onClick={() => void handleBrowse("export")}
              className="btn-secondary min-h-[38px] text-xs"
            >
              {pickingField === "export" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <FolderOpen size={13} />
              )}
              <span>Browse…</span>
            </button>
            <button
              type="button"
              disabled={savingExportDir}
              onClick={() => void handleSaveExportDir(false)}
              className="btn-primary min-h-[38px] text-xs"
            >
              {savingExportDir ? <Loader2 size={13} className="animate-spin" /> : null}
              <span>Save</span>
            </button>
            {status.exportDir && (
              <button
                type="button"
                disabled={savingExportDir}
                onClick={() => void handleSaveExportDir(true)}
                className="btn-secondary min-h-[38px] text-xs"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Live Session Bridge */}
      <section className="card space-y-3 border-2 border-line bg-bg-2 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="mono-head">Recommended</p>
            <h2 className="font-display text-base font-bold text-ink">
              Live Session Mode (One-Prompt Bridge)
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void copy("bridge-cmd", bridgeCmd)}
            className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
          >
            {copiedKey === "bridge-cmd" ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedKey === "bridge-cmd" ? "Copied" : "Copy wait command"}</span>
          </button>
        </div>
        <p className="text-xs text-muted">
          Pre-filled with your real repo &amp; data paths. Say{" "}
          <code className="font-mono font-semibold text-ink">
            &quot;Run open-etsy-studio in live session mode&quot;
          </code>{" "}
          so every <strong>Generate Copy</strong> or <strong>Generate Scenes</strong> click wakes
          your agent automatically.
        </p>
        <pre className="overflow-x-auto rounded-control border-2 border-line bg-terminal-bg p-3 font-mono text-xs leading-relaxed text-terminal-fg">
          {bridgeCmd}
        </pre>
      </section>

      {/* MCP Config Snippets */}
      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-ink">MCP Configuration Snippets</h2>
          <div role="group" aria-label="MCP client selector" className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "antigravity", label: "Antigravity" },
                { id: "claude", label: "Claude Code" },
                { id: "cursor", label: "Cursor" },
                { id: "codex", label: "Codex" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={clientTab === tab.id}
                onClick={() => setClientTab(tab.id)}
                className={`min-h-[32px] cursor-pointer rounded-control border-2 px-3 text-xs font-bold ${
                  clientTab === tab.id
                    ? "border-line bg-accent text-accent-on shadow-hard-xs"
                    : "border-hair bg-bg-2 text-muted hover:border-line hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative rounded-control border-2 border-line bg-terminal-bg p-4 text-terminal-fg">
          <button
            type="button"
            onClick={() => void copy("mcp", snippet)}
            className="absolute right-3 top-3 inline-flex cursor-pointer items-center gap-1 rounded-sm border border-hair/30 bg-card/10 px-2 py-1 font-mono text-[11px] font-semibold text-terminal-fg hover:bg-card/20"
          >
            {copiedKey === "mcp" ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedKey === "mcp" ? "Copied" : "Copy"}</span>
          </button>
          <pre className="overflow-x-auto pr-20 font-mono text-xs leading-relaxed">{snippet}</pre>
        </div>
        <p className="text-xs text-muted">
          Pre-filled with <code className="font-mono text-ink">{repoRoot}</code>. Server URL:{" "}
          <code className="font-mono text-ink">{status.serverUrl}</code>.
        </p>
      </section>

      <section className="card space-y-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal size={16} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-ink">studio-cli Fallback</h2>
          </div>
          <button
            type="button"
            onClick={() => void copy("cli", CLI_EXAMPLES)}
            className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
          >
            {copiedKey === "cli" ? <Check size={12} /> : <Copy size={12} />}
            <span>Copy examples</span>
          </button>
        </div>
        <pre className="overflow-x-auto rounded-control border-2 border-line bg-terminal-bg p-4 font-mono text-xs leading-relaxed text-terminal-fg">
          {CLI_EXAMPLES}
        </pre>
      </section>

      <section className="card space-y-2 p-5">
        <div className="flex items-center gap-2">
          <Chrome size={16} className="text-accent-text" aria-hidden="true" />
          <h2 className="font-display text-sm font-bold text-ink">Chrome Extension Clipper</h2>
        </div>
        <ol className="space-y-1 text-xs text-muted">
          <li>1. Visit <code className="font-mono text-ink">chrome://extensions</code> → Developer mode.</li>
          <li>2. Click <strong>Load unpacked</strong> → choose <code className="font-mono text-ink">{repoRoot}/extension</code>.</li>
          <li>3. Refresh this Studio tab — pairing happens automatically with zero sign-in.</li>
        </ol>
      </section>
    </div>
  );
}
