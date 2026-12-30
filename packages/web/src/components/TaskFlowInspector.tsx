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
import type { AgentTaskRecord } from "../lib/types";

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

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt) return "—";
  const start = Date.parse(startedAt);
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "—";
  const secs = Math.round((end - start) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

function getActiveNodeIndex(task: AgentTaskRecord): number {
  const pct = Math.max(0, Math.min(100, Math.round(task.progress_percent ?? 0)));
  if (task.status === "completed") return FULL_NODES.length - 1;
  if (task.status === "queued") return 0;
  for (let i = FULL_NODES.length - 1; i >= 0; i--) {
    if (pct >= FULL_NODES[i].minPct) return i;
  }
  return 0;
}

export function TaskFlowInspector({ task, kindLabel, onClose }: TaskFlowInspectorProps) {
  const [selectedKey, setSelectedKey] = useState<string>("claim");

  const activeIdx = useMemo(() => (task ? getActiveNodeIndex(task) : 0), [task]);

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

  if (!task) return null;

  const pct = Math.max(0, Math.min(100, Math.round(task.progress_percent ?? 0)));
  const resultObj = safeJsonParse(task.result_json);
  const combinedText = `${task.progress_message ?? ""} ${task.error_message ?? ""} ${task.result_json ?? ""}`.toLowerCase();
  const hasFallback =
    combinedText.includes("429") ||
    combinedText.includes("quota") ||
    combinedText.includes("prompt pack") ||
    combinedText.includes("i2i") ||
    combinedText.includes("manual_i2i");

  const isCopyOnly = task.kind.startsWith("copywriting") || task.kind === "listing.audit";
  const isFlowTask = task.kind === "scene.flow";
  const isSceneOnly = task.kind.startsWith("scene.");

  const nodeState = (node: FlowNodeDef, idx: number): NodeVisualState => {
    if (isCopyOnly && (node.key === "scene" || node.key === "scrub")) return "pending";
    if (isSceneOnly && (node.key === "draft" || node.key === "seo")) return "pending";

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
    if (pct >= node.donePct) {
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

  const thoughtText =
    selectedState === "failed" && task.error_message
      ? task.error_message
      : selectedNode.key === FULL_NODES[activeIdx].key && task.progress_message
        ? task.progress_message
        : selectedNode.key === "scene" && isFlowTask
          ? "Opens an isolated Google Flow /browser tab (Projects → New project → Agent settings → Image defaults: Nano Banana 3 · 1:1 · x2 · 1k · Medium), generates scenes, downloads, and passes to Sharp EXIF/C2PA scrubber."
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
          ? "Failed"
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
            <span>Duration: {formatDuration(task.started_at, task.completed_at)}</span>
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
                    {node.key === "scene" && isFlowTask ? "google-flow /browser" : node.tool}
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

        {/* Selected Node Details Footer */}
        <div className="grid gap-3 border-t-2 border-line bg-bg px-5 py-3.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div className="rounded-control border border-line bg-card p-3 shadow-hard-xs">
            <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-accent-text">
              {selectedNode.label} — Stage Notes
            </div>
            <p className="mt-1 text-xs leading-relaxed text-ink">{thoughtText}</p>
          </div>

          <div className="rounded-control border border-line bg-card p-3 shadow-hard-xs">
            <div className="font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-muted">
              Telemetry
            </div>
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11px]">
              <dt className="text-muted">tool</dt>
              <dd className="truncate font-semibold text-ink">{selectedNode.tool}</dd>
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
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}
