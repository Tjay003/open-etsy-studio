import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  Grid2x2,
  PenLine,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { Link } from "react-router-dom";
import type { AgentTaskRecord, TaskStageEvent } from "../lib/types";

export interface TaskFlowInspectorProps {
  task: AgentTaskRecord | null;
  kindLabel: string;
  onClose: () => void;
}

type NodeVisualState = "pending" | "active" | "done" | "warn" | "failed";

interface FlowNodeDef {
  key: string;
  label: string;
  tool: string;
  x: number;
  y: number;
  icon: typeof Zap;
  minPct: number;
  donePct: number;
  defaultThought: string;
}

const NODE_W = 134;
const NODE_H = 68;

const FULL_NODES: FlowNodeDef[] = [
  {
    key: "claim",
    label: "Claimed",
    tool: "studio_tasks_wait",
    x: 18,
    y: 122,
    icon: Zap,
    minPct: 1,
    donePct: 12,
    defaultThought: "Isolated fresh worker context claimed this task and loaded the active shop rules.",
  },
  {
    key: "sheet",
    label: "Contact Sheet",
    tool: "build_contact_sheet",
    x: 174,
    y: 122,
    icon: Grid2x2,
    minPct: 12,
    donePct: 26,
    defaultThought: "Deduplicating supplier images into contact-sheet.jpg and pinning sizing/dimension charts.",
  },
  {
    key: "vision",
    label: "Vision Inspect",
    tool: "read_file (images)",
    x: 330,
    y: 122,
    icon: Eye,
    minPct: 26,
    donePct: 38,
    defaultThought: "Inspecting contact sheet and full-res sizing charts to ground materials, colors, and measurements.",
  },
  {
    key: "draft",
    label: "SEO Draft",
    tool: "studio_draft_save",
    x: 486,
    y: 38,
    icon: PenLine,
    minPct: 38,
    donePct: 50,
    defaultThought: "Writing grounded title, 13 multi-word tags (<=20 chars), leaf category, and scannable description.",
  },
  {
    key: "seo",
    label: "SEO Score",
    tool: "scorecard.evaluate",
    x: 642,
    y: 38,
    icon: CheckCircle2,
    minPct: 50,
    donePct: 58,
    defaultThought: "Evaluating 8 Etsy/Google/Pinterest checks. Self-polishes once if score < 85 or any check warns.",
  },
  {
    key: "scene",
    label: "Scene Gen",
    tool: "image-generator",
    x: 486,
    y: 204,
    icon: Sparkles,
    minPct: 58,
    donePct: 82,
    defaultThought: "Generating shop-themed listing scenes anchored to the product reference photo (or saving a $0 I2I pack on 429 quota).",
  },
  {
    key: "scrub",
    label: "EXIF Scrub",
    tool: "scene_import_scrub",
    x: 642,
    y: 204,
    icon: ShieldCheck,
    minPct: 82,
    donePct: 96,
    defaultThought: "Sharp strips EXIF/IPTC/XMP/C2PA metadata and verifies 0 metadata bytes before saving to ./data/assets/.",
  },
  {
    key: "done",
    label: "Studio Sync",
    tool: "studio_tasks_update",
    x: 822,
    y: 122,
    icon: CheckCircle2,
    minPct: 96,
    donePct: 100,
    defaultThought: "Broadcast live SSE refresh to Studio so copy, scores, scenes, and prompt packs appear instantly.",
  },
];

const EDGES: Array<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 7],
  [2, 5],
  [5, 6],
  [6, 7],
];

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function safeJsonParse(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function formatDuration(
  startedAt: string | null,
  completedAt: string | null,
  nowMs = Date.now(),
): string {
  if (!startedAt) return "—";
  const start = Date.parse(startedAt);
  const end = completedAt ? Date.parse(completedAt) : nowMs;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "—";
  const secs = Math.round((end - start) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

function safeParseStageLog(raw: string | null | undefined): TaskStageEvent[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskStageEvent[]) : [];
  } catch {
    return [];
  }
}

function mapStageToNodeKey(stage: string): string {
  const s = stage.toLowerCase().trim();
  if (s === "claim") return "claim";
  if (s === "sheet" || s === "contact-sheet" || s === "contact_sheet" || s === "evidence") {
    return "sheet";
  }
  if (s === "vision" || s === "inspect") return "vision";
  if (s === "draft" || s === "copy" || s === "copywriting") return "draft";
  if (s === "seo" || s === "score" || s === "polish") return "seo";
  if (
    s === "scene" ||
    s === "prompts" ||
    s === "prompt" ||
    s.startsWith("flow") ||
    s.startsWith("scene")
  ) {
    return "scene";
  }
  if (s === "scrub" || s === "import") return "scrub";
  if (
    s === "done" ||
    s === "completed" ||
    s === "cancelled" ||
    s === "watchdog" ||
    s === "error"
  ) {
    return "done";
  }
  return s;
}

function stageBadgeClass(status: TaskStageEvent["status"]): string {
  switch (status) {
    case "done":
      return "border-ok-fg/40 bg-ok-bg text-ok-fg";
    case "warn":
      return "border-[#B45309]/50 bg-warn-bg text-warn-fg";
    case "failed":
      return "border-danger-fg/50 bg-danger-bg text-danger-fg";
    case "started":
      return "border-accent/60 bg-[#FFF7F2] text-accent-text";
    default:
      return "border-hair bg-bg-2 text-muted";
  }
}

function getActiveNodeIndex(
  task: AgentTaskRecord,
  stageLog: TaskStageEvent[],
  isCopyOnly: boolean,
): number {
  const pct = Math.max(0, Math.min(100, Math.round(task.progress_percent ?? 0)));
  if (task.status === "completed") return FULL_NODES.length - 1;
  if (task.status === "queued") return 0;

  let pctIdx = 0;
  for (let i = FULL_NODES.length - 1; i >= 0; i--) {
    if (pct >= FULL_NODES[i].minPct) {
      pctIdx = i;
      break;
    }
  }

  if (stageLog.length > 0) {
    const last = stageLog[stageLog.length - 1];
    const lastKey = mapStageToNodeKey(last.stage);
    const eventIdx = FULL_NODES.findIndex((n) => n.key === lastKey);
    if (task.status === "processing" && last.status === "done") {
      if (last.stage === "flow.warmup") {
        return pctIdx;
      }
      if ((lastKey === "draft" || lastKey === "seo") && !isCopyOnly) {
        return Math.max(5, pctIdx);
      }
      if (eventIdx >= 0) {
        return Math.max(Math.min(FULL_NODES.length - 1, eventIdx + 1), pctIdx);
      }
    }
    if (last.stage === "flow.warmup") {
      return pctIdx;
    }
    if (eventIdx >= 0) {
      return Math.max(eventIdx, pctIdx);
    }
  }

  return pctIdx;
}

export function TaskFlowInspector({ task, kindLabel, onClose }: TaskFlowInspectorProps) {
  const [selectedKey, setSelectedKey] = useState<string>("claim");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const stageLog = useMemo(
    () =>
      task
        ? Array.isArray(task.stage_log)
          ? task.stage_log
          : safeParseStageLog(task.stage_log_json)
        : [],
    [task],
  );

  const payloadObj = useMemo(
    () => (task ? safeJsonParse(task.payload_json) : null),
    [task],
  );

  const isCopyOnlyTask = Boolean(
    task && (task.kind.startsWith("copywriting") || task.kind === "listing.audit"),
  );

  const eventsByNode = useMemo(() => {
    const map = new Map<string, TaskStageEvent[]>();
    for (const ev of stageLog) {
      const key = mapStageToNodeKey(ev.stage);
      const list = map.get(key) ?? [];
      list.push(ev);
      map.set(key, list);
    }
    return map;
  }, [stageLog]);

  const activeIdx = useMemo(
    () => (task ? getActiveNodeIndex(task, stageLog, isCopyOnlyTask) : 0),
    [task, stageLog, isCopyOnlyTask],
  );

  useEffect(() => {
    if (!task || task.status !== "processing") return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [task]);

  useEffect(() => {
    if (!task) return;
    setSelectedKey(FULL_NODES[activeIdx]?.key ?? "claim");
  }, [task?.id, activeIdx, task]);

  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, onClose]);

  const resultObj = useMemo(
    () => (task ? safeJsonParse(task.result_json) : null),
    [task],
  );

  const projectUrl = useMemo(() => {
    for (let i = stageLog.length - 1; i >= 0; i--) {
      const url = stageLog[i]?.metrics?.projectUrl;
      if (typeof url === "string" && url.trim()) return url.trim();
    }
    return typeof resultObj?.projectUrl === "string" && resultObj.projectUrl.trim()
      ? resultObj.projectUrl.trim()
      : null;
  }, [stageLog, resultObj]);

  const timingPills = useMemo(() => {
    const pills: Array<{ label: string; value: string; tone?: "ok" | "accent" | "neutral" }> = [];
    const sheetDone = [...stageLog].reverse().find((e) => e.stage === "sheet" && e.status === "done");
    if (sheetDone?.metrics?.durationSec !== undefined) {
      pills.push({ label: "Sheet", value: `${sheetDone.metrics.durationSec}s`, tone: "neutral" });
    }
    const copyDone = [...stageLog].reverse().find((e) => (e.stage === "copy" || e.stage === "done") && e.status === "done" && typeof e.metrics?.durationSec === "number");
    if (copyDone?.metrics) {
      const prov = typeof copyDone.metrics.provider === "string" ? copyDone.metrics.provider : "";
      const spd = typeof copyDone.metrics.speedProfile === "string" ? ` (${copyDone.metrics.speedProfile})` : "";
      pills.push({
        label: prov ? `${prov}${spd}` : "AI",
        value: `${copyDone.metrics.durationSec}s`,
        tone: "accent",
      });
    }
    const warmDone = stageLog.find((e) => e.stage === "flow.warmup" && e.status === "done");
    if (warmDone) {
      pills.push({ label: "Flow Warmup", value: "parallel", tone: "ok" });
    }
    const flowFinish = [...stageLog].reverse().find((e) => e.stage === "flow.finish" && typeof e.metrics?.durationSec === "number");
    if (flowFinish?.metrics?.durationSec !== undefined) {
      pills.push({ label: "Flow", value: `${flowFinish.metrics.durationSec}s`, tone: "neutral" });
    }
    return pills;
  }, [stageLog]);

  if (!task) return null;

  const pct = Math.max(0, Math.min(100, Math.round(task.progress_percent ?? 0)));
  const combinedText = `${task.progress_message ?? ""} ${task.error_message ?? ""} ${task.result_json ?? ""}`.toLowerCase();
  const isRateLimited =
    combinedText.includes("rate_limited") ||
    combinedText.includes("rate or quota limit") ||
    combinedText.includes("rate limit reached") ||
    stageLog.some((e) => e.stage === "flow.rate_limit");
  const hasFallback =
    !isRateLimited &&
    (combinedText.includes("429") ||
      combinedText.includes("quota") ||
      combinedText.includes("prompt pack") ||
      combinedText.includes("i2i") ||
      combinedText.includes("manual_i2i"));

  const isCopyOnly = task.kind.startsWith("copywriting") || task.kind === "listing.audit";
  const isFlowTask = task.kind === "scene.flow";
  const isSceneOnly = task.kind.startsWith("scene.");
  const includesCopy =
    !isSceneOnly ||
    payloadObj?.includeCopywriting === true ||
    stageLog.some((e) => {
      const k = mapStageToNodeKey(e.stage);
      return k === "draft" || k === "seo";
    });

  const nodeState = (node: FlowNodeDef, idx: number): NodeVisualState => {
    if (isCopyOnly && (node.key === "scene" || node.key === "scrub")) return "pending";
    if (isSceneOnly && !includesCopy && (node.key === "draft" || node.key === "seo")) {
      return "pending";
    }

    const evs = eventsByNode.get(node.key);
    if (evs && evs.length > 0) {
      const last = evs[evs.length - 1];
      if (last.status === "failed") return "failed";
      if (last.status === "warn") return "warn";
      if (last.status === "done") {
        if (node.key === "scene" && hasFallback) return "warn";
        return "done";
      }
      if (last.status === "started" || last.status === "info") {
        if (task.status === "completed" || (task.status === "processing" && idx < activeIdx)) {
          return node.key === "scene" && hasFallback ? "warn" : "done";
        }
        return task.status === "processing" ? "active" : "pending";
      }
    }

    if (task.status === "completed") {
      if (node.key === "scene" && hasFallback) return "warn";
      return "done";
    }
    if (task.status === "queued") return "pending";
    if (task.status === "failed") {
      if (idx < activeIdx) return "done";
      if (idx === activeIdx) return "failed";
      return "pending";
    }
    if (task.status === "cancelled") {
      return idx < activeIdx ? "done" : "pending";
    }
    // processing
    if (idx < activeIdx || pct >= node.donePct) {
      if (node.key === "scene" && hasFallback) return "warn";
      return "done";
    }
    if (idx === activeIdx || (pct >= node.minPct && pct < node.donePct)) {
      if (node.key === "scene" && hasFallback) return "warn";
      return "active";
    }
    return "pending";
  };

  const selectedNode = FULL_NODES.find((n) => n.key === selectedKey) ?? FULL_NODES[activeIdx];
  const selectedState = nodeState(selectedNode, FULL_NODES.indexOf(selectedNode));
  const selectedNodeEvents = eventsByNode.get(selectedNode.key) ?? [];
  const latestNodeEvent =
    selectedNodeEvents.length > 0 ? selectedNodeEvents[selectedNodeEvents.length - 1] : null;
  const selectedToolLabel =
    selectedNode.key === "scene" && isFlowTask ? "flow-runner.mjs (0 tokens)" : selectedNode.tool;

  const thoughtText =
    selectedState === "failed" && task.error_message
      ? task.error_message
      : latestNodeEvent?.note
        ? latestNodeEvent.note
        : selectedNode.key === FULL_NODES[activeIdx].key && task.progress_message
          ? task.progress_message
          : selectedNode.key === "scene" && isFlowTask
            ? "Runs deterministic flow-runner.mjs (0 LLM browser tokens) against your signed-in Google Flow profile, captures generated scenes, and passes them through Sharp EXIF/C2PA scrubbing."
            : selectedNode.key === "scene" && hasFallback
              ? "Image generator hit quota or pack mode — saved a grounded $0 I2I Prompt Pack in Scenes & Prompts for manual generation + dropzone auto-scrub."
              : selectedNode.defaultThought;

  const statusChipClass =
    task.status === "completed"
      ? "bg-ok-bg text-ok-fg"
      : task.status === "processing"
        ? "bg-info-bg text-info-fg"
        : task.status === "failed"
          ? "bg-danger-bg text-danger-fg"
          : "bg-warn-bg text-warn-fg";

  const statusLabel =
    task.status === "completed"
      ? hasFallback
        ? "Completed · Pack"
        : "Completed"
      : task.status === "processing"
        ? `Working · ${pct}%`
        : task.status === "failed"
          ? isRateLimited
            ? "Stopped · Rate Limit"
            : "Failed"
          : task.status === "cancelled"
            ? "Cancelled"
            : "Queued";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect workflow for ${kindLabel}`}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-card border-2 border-line bg-card text-ink shadow-hard-lg"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-line bg-bg-2 px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] font-bold uppercase tracking-[0.06em] text-accent-text">
              <span>Inspect Flow</span>
              <span className="text-muted">•</span>
              <span className="text-muted">{task.id.slice(0, 14)}</span>
            </div>
            <h2 className="mt-0.5 truncate font-display text-lg font-bold text-ink">
              {kindLabel}
              {task.product_id ? ` — ${task.product_id.slice(0, 12)}` : " — Shop Task"}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <span className={`chip border-line ${statusChipClass}`}>{statusLabel}</span>
            {task.product_id && (
              <Link
                to={`/studio/${task.product_id}`}
                onClick={onClose}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-control border border-line bg-card px-3 text-xs font-bold text-ink shadow-hard-xs hover:bg-bg"
              >
                <span>Open Studio</span>
                <ExternalLink size={12} aria-hidden="true" />
              </Link>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close flow inspector"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Live Progress Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hair bg-card px-5 py-2.5 text-xs">
          <p className="truncate font-semibold text-ink">
            {task.error_message ? (
              <span className="text-danger-fg">{task.error_message}</span>
            ) : (
              task.progress_message ?? "Waiting for agent update…"
            )}
          </p>
          <div className="flex items-center gap-3 font-mono text-[10.5px] text-muted">
            <span>Duration: {formatDuration(task.started_at, task.completed_at, nowMs)}</span>
            <span className="font-bold text-ink">{pct}%</span>
          </div>
        </div>

        {/* n8n Dotted Blueprint Canvas */}
        <div
          className="flex-1 overflow-auto p-5"
          style={{
            backgroundColor: "#FCF9F4",
            backgroundImage: "radial-gradient(#D9D0C1 1.2px, transparent 1.2px)",
            backgroundSize: "20px 20px",
          }}
        >
          <div className="relative mx-auto h-[340px] w-[976px]">
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox="0 0 976 340"
              aria-hidden="true"
            >
              {EDGES.map(([a, b]) => {
                const na = FULL_NODES[a];
                const nb = FULL_NODES[b];
                const d = bezierPath(
                  na.x + NODE_W,
                  na.y + NODE_H / 2,
                  nb.x,
                  nb.y + NODE_H / 2,
                );
                const sa = nodeState(na, a);
                const sb = nodeState(nb, b);
                const isDoneWire = sa === "done" && (sb === "done" || sb === "warn");
                const isActiveWire = sa === "active" || sb === "active";
                const stroke = isDoneWire
                  ? "#22A05A"
                  : isActiveWire
                    ? "#F1641E"
                    : "#C8BFB0";

                return (
                  <g key={`${a}-${b}`}>
                    <path
                      d={d}
                      fill="none"
                      stroke="#E4DCCD"
                      strokeWidth={3.5}
                      strokeLinecap="round"
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={isActiveWire || isDoneWire ? 3 : 2}
                      strokeLinecap="round"
                      strokeDasharray={isDoneWire ? undefined : isActiveWire ? undefined : "4 5"}
                      className={isActiveWire ? "oes-wire-active" : undefined}
                    />
                    {isActiveWire && (
                      <circle r={4.5} fill="#F1641E" stroke="#18181B" strokeWidth={1.5}>
                        <animateMotion dur="1.3s" repeatCount="indefinite" path={d} />
                      </circle>
                    )}
                  </g>
                );
              })}

              {/* Quota / $0 I2I Prompt Pack Fallback Branch */}
              {hasFallback && (
                <g>
                  <path
                    d={bezierPath(553, 272, 650, 304)}
                    fill="none"
                    stroke="#B45309"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    className="oes-wire-fallback"
                  />
                  <circle r={3.5} fill="#D97706" stroke="#18181B" strokeWidth={1}>
                    <animateMotion
                      dur="1.6s"
                      repeatCount="indefinite"
                      path={bezierPath(553, 272, 650, 304)}
                    />
                  </circle>
                </g>
              )}
            </svg>

            {FULL_NODES.map((node, idx) => {
              const Icon = node.icon;
              const st = nodeState(node, idx);
              const isSelected = selectedNode.key === node.key;
              const isSkipped =
                (isCopyOnly && (node.key === "scene" || node.key === "scrub")) ||
                (isSceneOnly && (node.key === "draft" || node.key === "seo"));

              const cardStyle =
                st === "active"
                  ? "border-accent bg-[#FFF7F2] oes-node-active"
                  : st === "done"
                    ? "border-line bg-[#F5FBF7]"
                    : st === "warn"
                      ? "border-[#B45309] bg-warn-bg shadow-[3px_3px_0_#B45309]"
                      : st === "failed"
                        ? "border-danger-fg bg-danger-bg shadow-[3px_3px_0_#7F1D1D]"
                        : isSkipped
                          ? "border-hair bg-bg-2 opacity-50"
                          : "border-line bg-card opacity-75";

              const icoStyle =
                st === "active"
                  ? "bg-accent text-white"
                  : st === "done"
                    ? "bg-ok-bg text-ok-fg"
                    : st === "warn"
                      ? "bg-warn-bg text-warn-fg"
                      : st === "failed"
                        ? "bg-danger-bg text-danger-fg"
                        : "bg-bg-2 text-muted";

              return (
                <button
                  key={node.key}
                  type="button"
                  onClick={() => setSelectedKey(node.key)}
                  style={{ left: node.x, top: node.y, width: NODE_W }}
                  className={`absolute cursor-pointer rounded-control border-2 p-2.5 text-left shadow-hard-sm transition-transform hover:-translate-y-0.5 ${cardStyle} ${
                    isSelected ? "outline outline-2 outline-offset-2 outline-ink" : ""
                  }`}
                >
                  {idx > 0 && (
                    <span
                      className={`absolute -left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2 border-line ${
                        st === "active" ? "bg-accent" : "bg-card"
                      }`}
                    />
                  )}
                  <div className="mb-1.5 flex items-center justify-between gap-1">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-md border border-line ${icoStyle}`}
                    >
                      <Icon size={13} aria-hidden="true" />
                    </span>
                    <span className="font-mono text-[9.5px] font-bold uppercase text-muted">
                      {st === "done"
                        ? "DONE"
                        : st === "active"
                          ? "LIVE"
                          : st === "warn"
                            ? "PACK"
                            : st === "failed"
                              ? "ERR"
                              : isSkipped
                                ? "SKIP"
                                : `${node.minPct}%`}
                    </span>
                  </div>
                  <div className="font-display text-[11.5px] font-bold leading-tight text-ink">
                    {node.label}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[9.5px] text-muted">
                    {node.key === "scene" && isFlowTask ? "flow-runner.mjs (0 tokens)" : node.tool}
                  </div>
                  {idx < FULL_NODES.length - 1 && (
                    <span
                      className={`absolute -right-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2 border-line ${
                        st === "done" ? "bg-live" : st === "active" ? "bg-accent" : "bg-card"
                      }`}
                    />
                  )}
                </button>
              );
            })}

            {hasFallback && (
              <div
                style={{ left: 650, top: 288 }}
                className="chip absolute border-[#B45309] bg-warn-bg text-warn-fg shadow-hard-xs"
              >
                <AlertTriangle size={11} aria-hidden="true" />
                <span>$0 I2I Prompt Pack Fallback</span>
              </div>
            )}
          </div>
        </div>

        {/* Selected Node Details & Live Stage Log Footer */}
        <div className="space-y-3 border-t-2 border-line bg-bg px-5 py-3.5">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="rounded-control border border-line bg-card p-3 shadow-hard-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-accent-text">
                  {selectedNode.label} — Stage Notes
                </div>
                {projectUrl && (
                  <a
                    href={projectUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded border border-line bg-bg-2 px-1.5 py-0.5 font-mono text-[10px] font-bold text-ink hover:bg-accent-soft"
                  >
                    <span>Open Flow Project</span>
                    <ExternalLink size={10} aria-hidden="true" />
                  </a>
                )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink">{thoughtText}</p>
            </div>

            <div className="rounded-control border border-line bg-card p-3 shadow-hard-xs">
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
                Telemetry
              </div>
              <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11px]">
                <dt className="text-muted">tool</dt>
                <dd className="truncate font-semibold text-ink">{selectedToolLabel}</dd>
                <dt className="text-muted">status</dt>
                <dd className="font-semibold text-ink">{selectedState}</dd>
                <dt className="text-muted">kind</dt>
                <dd className="truncate font-semibold text-ink">{task.kind}</dd>
                {resultObj && typeof resultObj.seoScore === "number" && (
                  <>
                    <dt className="text-muted">seo</dt>
                    <dd className="font-semibold text-ok-fg">{String(resultObj.seoScore)}/100</dd>
                  </>
                )}
                {latestNodeEvent?.metrics &&
                  Object.entries(latestNodeEvent.metrics)
                    .filter(([k]) => k !== "projectUrl")
                    .slice(0, 3)
                    .map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt className="text-muted">{k}</dt>
                        <dd className="truncate font-semibold text-ink">{String(v ?? "—")}</dd>
                      </div>
                    ))}
              </dl>
            </div>
          </div>

          {timingPills.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {timingPills.map((pill) => (
                <span
                  key={pill.label}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold ${
                    pill.tone === "ok"
                      ? "border-ok-fg/40 bg-ok-bg text-ok-fg"
                      : pill.tone === "accent"
                        ? "border-accent/50 bg-[#FFF7F2] text-accent-text"
                        : "border-hair bg-card text-ink"
                  }`}
                >
                  <span className="text-muted">{pill.label}:</span>
                  <span>{pill.value}</span>
                </span>
              ))}
            </div>
          )}

          <div className="rounded-control border border-line bg-card p-3 shadow-hard-xs">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
                Live Stage Log ({stageLog.length})
              </div>
              {projectUrl && (
                <a
                  href={projectUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[10px] font-bold text-accent-text hover:underline"
                >
                  <span>Open Flow Project ↗</span>
                </a>
              )}
            </div>
            {stageLog.length === 0 ? (
              <p className="font-mono text-[11px] text-muted">
                No stage events recorded yet — showing percentage-based estimate.
              </p>
            ) : (
              <ul className="max-h-28 space-y-1 overflow-y-auto pr-1 font-mono text-[11px]">
                {stageLog.map((ev, i) => {
                  const time = ev.ts
                    ? new Date(ev.ts).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })
                    : "—";
                  const evProjectUrl =
                    typeof ev.metrics?.projectUrl === "string" && ev.metrics.projectUrl.trim()
                      ? ev.metrics.projectUrl.trim()
                      : null;
                  return (
                    <li
                      key={`${ev.ts}-${ev.stage}-${i}`}
                      className="flex flex-wrap items-baseline gap-2 border-b border-hair/60 pb-1 last:border-b-0 last:pb-0"
                    >
                      <span className="shrink-0 text-[10px] text-muted">{time}</span>
                      <span
                        className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0 text-[9.5px] font-bold uppercase ${stageBadgeClass(
                          ev.status,
                        )}`}
                      >
                        {ev.stage}
                      </span>
                      <span className="min-w-0 flex-1 font-sans text-xs text-ink">{ev.note}</span>
                      {evProjectUrl && (
                        <a
                          href={evProjectUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 font-mono text-[10px] font-bold text-accent-text hover:underline"
                        >
                          Open Flow Project ↗
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
