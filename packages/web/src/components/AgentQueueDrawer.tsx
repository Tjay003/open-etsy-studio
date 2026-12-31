import { useEffect, useState } from "react";
import { CheckCircle2, Clock, GitBranch, Loader2, RotateCcw, Sparkles, Trash2, X, XCircle } from "lucide-react";
import { studioApi } from "../lib/api";
import type { AgentTaskRecord, FlowBrowserPreference, FlowStatusInfo } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { TaskFlowInspector } from "./TaskFlowInspector";

export interface AgentQueueDrawerProps {
  open: boolean;
  onClose: () => void;
  shopId: string | null;
  agentConnected: boolean;
  agentListening?: boolean;
  refreshToken: number;
  onTasksChanged?: () => void;
}

const KIND_LABELS: Record<string, string> = {
  "copywriting.create": "Write Etsy Copy",
  "copywriting.tweak": "Revise Copy",
  "scene.generate": "Generate Scenes",
  "scene.flow": "Copy + Google Flow (/browser)",
  "scene.prompts": "Write I2I Prompts",
  "listing.audit": "SEO Audit",
  "listing.full": "Copy + Scenes",
  "shop.analyze_theme": "Analyze Shop Theme",
  "shop.analyze_slot_theme": "Analyze Slot Theme",
};

function isRateLimitedTask(task: AgentTaskRecord): boolean {
  const combined = `${task.progress_message ?? ""} ${task.error_message ?? ""} ${task.result_json ?? ""}`.toLowerCase();
  return combined.includes("rate_limited") || combined.includes("rate or quota limit") || combined.includes("rate limit reached");
}

function taskBadge(task: AgentTaskRecord) {
  switch (task.status) {
    case "completed":
      return { className: "bg-ok-bg text-ok-fg", label: "Completed" };
    case "processing":
      return { className: "bg-info-bg text-info-fg", label: "Working" };
    case "failed":
      return isRateLimitedTask(task)
        ? { className: "bg-warn-bg text-warn-fg", label: "Rate Limited" }
        : { className: "bg-danger-bg text-danger-fg", label: "Failed" };
    case "cancelled":
      return { className: "bg-bg-2 text-muted", label: "Cancelled" };
    default:
      return { className: "bg-warn-bg text-warn-fg", label: "Queued" };
  }
}

export function AgentQueueDrawer({
  open,
  onClose,
  shopId,
  agentConnected,
  agentListening = false,
  refreshToken,
  onTasksChanged,
}: AgentQueueDrawerProps) {
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"cancel" | "clear" | null>(null);
  const [confirmMode, setConfirmMode] = useState<"cancel" | "clear" | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [flowStatus, setFlowStatus] = useState<FlowStatusInfo | null>(null);
  const [launchingFlow, setLaunchingFlow] = useState(false);

  const handleChangeFlowBrowser = async (nextPref: FlowBrowserPreference) => {
    setError(null);
    try {
      const next = await studioApi.setFlowBrowser(nextPref);
      setFlowStatus(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not switch Google Flow browser");
    }
  };

  const handleLaunchFlowLogin = async () => {
    setLaunchingFlow(true);
    setError(null);
    try {
      const next = await studioApi.launchFlowLogin();
      setFlowStatus(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not open Google Flow sign-in window");
    } finally {
      setLaunchingFlow(false);
    }
  };

  const handleClearRateLimit = async () => {
    setError(null);
    try {
      const next = await studioApi.clearFlowRateLimit();
      setFlowStatus(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not dismiss Google Flow notice");
    }
  };

  const handleCancelTask = async (taskId: string) => {
    setCancellingId(taskId);
    setError(null);
    try {
      await studioApi.cancelTask(taskId);
      const next = await studioApi.listTasks({ shopId });
      setTasks(next);
      onTasksChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not cancel task");
    } finally {
      setCancellingId(null);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    setRetryingId(taskId);
    setError(null);
    try {
      await studioApi.retryTask(taskId);
      const next = await studioApi.listTasks({ shopId });
      setTasks(next);
      onTasksChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not retry task");
    } finally {
      setRetryingId(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    studioApi
      .listTasks({ shopId })
      .then((items) => {
        if (active) setTasks(items);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load queue");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    studioApi
      .getFlowStatus()
      .then((info) => {
        if (active) setFlowStatus(info);
      })
      .catch(() => {
        if (active) setFlowStatus(null);
      });
    return () => {
      active = false;
    };
  }, [open, shopId, refreshToken]);

  useEffect(() => {
    if (!open || !flowStatus?.loginInProgress) return;
    const timer = window.setInterval(() => {
      studioApi
        .getFlowStatus()
        .then((info) => setFlowStatus(info))
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, flowStatus?.loginInProgress]);

  useEffect(() => {
    if (!open || confirmMode !== null || inspectedTaskId !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, confirmMode, inspectedTaskId, onClose]);

  if (!open) return null;

  const inspectedTask = inspectedTaskId
    ? tasks.find((t) => t.id === inspectedTaskId) ?? null
    : null;

  const queuedCount = tasks.filter((t) => t.status === "queued").length;
  const finishedCount = tasks.filter((t) =>
    ["completed", "failed", "cancelled"].includes(t.status),
  ).length;

  const handleConfirm = async () => {
    const mode = confirmMode;
    if (!mode) return;
    setPendingAction(mode);
    setError(null);
    try {
      if (mode === "cancel") {
        await studioApi.cancelAllTasks(shopId ?? undefined);
      } else {
        await studioApi.clearTaskHistory(shopId ?? undefined);
      }
      const next = await studioApi.listTasks({ shopId });
      setTasks(next);
      onTasksChanged?.();
      setConfirmMode(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Queue action failed");
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Agent task queue"
        onClick={onClose}
        className="fixed inset-0 z-40 flex justify-end bg-ink/40 backdrop-blur-sm"
      >
        <aside
          onClick={(e) => e.stopPropagation()}
          className="flex h-full w-full max-w-md flex-col border-l-2 border-line bg-bg text-ink shadow-hard-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-4">
            <div>
              <h2 className="font-display text-base font-bold text-ink">Agent Queue</h2>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    agentListening
                      ? "bg-live animate-pulse"
                      : agentConnected
                        ? "bg-live"
                        : "bg-muted"
                  }`}
                />
                {agentListening
                  ? "Live session listening — clicks run automatically"
                  : agentConnected
                    ? "Agent connected (heartbeat active)"
                    : "Waiting for MCP agent or live bridge"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close agent queue"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-1.5 border-b border-hair bg-bg-2/60 px-5 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                {flowStatus?.rateLimited ? (
                  <span className="chip border-line bg-warn-bg text-warn-fg">
                    <span>Flow Rate-Limited</span>
                  </span>
                ) : flowStatus?.signedIn ? (
                  <span className="chip border-line bg-ok-bg text-ok-fg">
                    <Sparkles size={11} aria-hidden="true" />
                    <span>Google Flow Ready</span>
                  </span>
                ) : (
                  <span className="chip border-hair bg-card text-muted">
                    <span>{flowStatus ? "Flow not signed in" : "Flow status unavailable"}</span>
                  </span>
                )}
                {flowStatus?.loginInProgress && (
                  <Loader2 size={13} className="animate-spin text-accent-text" aria-hidden="true" />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {flowStatus?.availableBrowsers && flowStatus.availableBrowsers.length > 0 && (
                  <select
                    aria-label="Google Flow browser"
                    value={flowStatus.browserPreference ?? "auto"}
                    onChange={(e) =>
                      void handleChangeFlowBrowser(e.target.value as FlowBrowserPreference)
                    }
                    className="min-h-[28px] rounded-control border border-line bg-card px-2 text-[11px] font-semibold text-ink"
                  >
                    <option value="auto">
                      {(() => {
                        const def = flowStatus.availableBrowsers?.find((b) => b.isSystemDefault);
                        return def ? `Default (${def.name})` : "Auto";
                      })()}
                    </option>
                    {flowStatus.availableBrowsers.map((b) => (
                      <option key={b.id} value={b.id} disabled={!b.installed}>
                        {b.name}{b.installed ? "" : " (missing)"}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={launchingFlow || Boolean(flowStatus?.loginInProgress)}
                  onClick={() => void handleLaunchFlowLogin()}
                  className="btn-secondary min-h-[28px] px-2.5 text-[11px] disabled:opacity-60"
                >
                  {launchingFlow || flowStatus?.loginInProgress ? (
                    <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={12} aria-hidden="true" />
                  )}
                  <span>
                    {flowStatus?.signedIn ? "Reconnect Flow" : "Connect Google Flow"}
                  </span>
                </button>
              </div>
            </div>
            {flowStatus?.loginInProgress && (
              <p className="text-[11px] font-semibold text-accent-text">
                Sign in on Google Flow in the browser window, then close that window to confirm.
              </p>
            )}
            {!flowStatus?.signedIn && !flowStatus?.loginInProgress && flowStatus?.lastLoginError && (
              <p className="text-[11px] font-medium text-danger-fg">{flowStatus.lastLoginError}</p>
            )}
            {flowStatus?.rateLimited && flowStatus.rateLimitMessage && (
              <div
                role="alert"
                className="flex items-start justify-between gap-2 rounded-control border border-[#B45309] bg-warn-bg px-2.5 py-2 text-[11px] text-warn-fg"
              >
                <p className="font-medium leading-snug">{flowStatus.rateLimitMessage}</p>
                <button
                  type="button"
                  onClick={() => void handleClearRateLimit()}
                  className="shrink-0 cursor-pointer rounded border border-[#B45309]/50 bg-card px-1.5 py-0.5 text-[10px] font-bold text-warn-fg hover:bg-bg"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b border-hair bg-card px-5 py-2.5">
            <button
              type="button"
              disabled={queuedCount === 0 || pendingAction !== null}
              onClick={() => setConfirmMode("cancel")}
              className="btn-secondary min-h-[34px] px-3 text-xs"
            >
              <XCircle size={13} aria-hidden="true" />
              <span>Cancel all queued ({queuedCount})</span>
            </button>
            <button
              type="button"
              disabled={finishedCount === 0 || pendingAction !== null}
              onClick={() => setConfirmMode("clear")}
              className="btn-secondary min-h-[34px] px-3 text-xs"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Clear history ({finishedCount})</span>
            </button>
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
            {error && (
              <div
                role="alert"
                className="rounded-control border border-danger-fg bg-danger-bg p-3 text-xs font-semibold text-danger-fg"
              >
                {error}
              </div>
            )}

            {loading && tasks.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                <span>Loading queue…</span>
              </div>
            ) : tasks.length === 0 ? (
              <div className="rounded-card border border-hair bg-card p-6 text-center">
                <Clock size={22} className="mx-auto text-muted" aria-hidden="true" />
                <p className="mt-2 font-display text-sm font-bold text-ink">Queue is calm</p>
                <p className="mt-1 text-xs text-muted">
                  Select products in My Products or Studio to queue work for Antigravity, Claude
                  Code, Cursor, or Codex.
                </p>
              </div>
            ) : (
              tasks.map((task) => {
                const badge = taskBadge(task);
                const pct = Math.max(0, Math.min(100, Math.round(task.progress_percent ?? 0)));
                return (
                  <div
                    key={task.id}
                    className="space-y-2 rounded-control border border-line bg-card p-3 shadow-hard-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-ink">
                        {KIND_LABELS[task.kind] ?? task.kind}
                      </span>
                      <span className={`chip border-line ${badge.className}`}>{badge.label}</span>
                    </div>
                    {task.progress_message && (
                      <p className="text-xs text-muted">{task.progress_message}</p>
                    )}
                    {task.error_message && (
                      <p className="text-xs font-semibold text-danger-fg">{task.error_message}</p>
                    )}
                    {(task.status === "processing" || task.status === "queued") && (
                      <div className="h-1.5 w-full overflow-hidden rounded-full border border-hair bg-bg-2">
                        <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                    <div className="flex items-center justify-between font-mono text-[10px] text-muted">
                      <span>{task.product_id ? `ID: ${task.product_id.slice(0, 8)}` : "Shop task"}</span>
                      <span className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setInspectedTaskId(task.id)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-bg-2 px-1.5 py-0.5 font-sans text-[10px] font-bold text-ink hover:bg-accent-soft"
                        >
                          <GitBranch size={10} aria-hidden="true" />
                          <span>Inspect flow</span>
                        </button>
                        {(task.status === "queued" || task.status === "processing") && (
                          <button
                            type="button"
                            disabled={cancellingId === task.id}
                            onClick={() => void handleCancelTask(task.id)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded border border-danger-fg bg-danger-bg px-1.5 py-0.5 font-sans text-[10px] font-bold text-danger-fg hover:opacity-90 disabled:opacity-60"
                          >
                            <XCircle size={10} aria-hidden="true" />
                            <span>{cancellingId === task.id ? "Cancelling…" : "Cancel"}</span>
                          </button>
                        )}
                        {(task.status === "failed" || task.status === "cancelled") && (
                          <button
                            type="button"
                            disabled={retryingId === task.id}
                            onClick={() => void handleRetryTask(task.id)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-bg-2 px-1.5 py-0.5 font-sans text-[10px] font-bold text-ink hover:bg-accent-soft"
                          >
                            <RotateCcw size={10} />
                            <span>{retryingId === task.id ? "Retrying…" : "Retry"}</span>
                          </button>
                        )}
                        {task.status === "completed" && (
                          <CheckCircle2 size={11} className="text-ok-fg" aria-hidden="true" />
                        )}
                        {new Date(task.created_at).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>

      <TaskFlowInspector
        task={inspectedTask}
        kindLabel={inspectedTask ? (KIND_LABELS[inspectedTask.kind] ?? inspectedTask.kind) : ""}
        onClose={() => setInspectedTaskId(null)}
      />

      <ConfirmDialog
        open={confirmMode !== null}
        title={confirmMode === "cancel" ? "Cancel all queued tasks?" : "Clear finished task history?"}
        description={
          confirmMode === "cancel"
            ? `This cancels ${queuedCount} queued task${queuedCount === 1 ? "" : "s"} waiting for your AI agent.`
            : `This removes ${finishedCount} completed, failed, or cancelled log entr${finishedCount === 1 ? "y" : "ies"}.`
        }
        confirmLabel={confirmMode === "cancel" ? "Cancel queued" : "Clear history"}
        tone={confirmMode === "cancel" ? "danger" : "default"}
        pending={pendingAction !== null}
        onConfirm={() => void handleConfirm()}
        onCancel={() => setConfirmMode(null)}
      />
    </>
  );
}
