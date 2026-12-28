import { useState } from "react";
import { Link } from "react-router-dom";
import { Bot, Check, Chrome, Copy, HardDrive, RefreshCw, Terminal } from "lucide-react";
import { buildMcpConfigJson } from "../lib/prompts";
import type { StudioStatus } from "../lib/types";

export interface AgentConnectPageProps {
  status: StudioStatus;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

const CLI_EXAMPLES = `node packages/mcp/dist/cli.js list
node packages/mcp/dist/cli.js studio_status '{"agentName":"CLI Agent"}'
node packages/mcp/dist/cli.js wait --agent "Antigravity" --capabilities vision,image_gen
node packages/mcp/dist/cli.js studio_tasks_list '{"status":"queued"}'
node packages/mcp/dist/cli.js studio_product_build_contact_sheet '{"productId":"<productId>"}'
node packages/mcp/dist/cli.js studio_draft_save '{"productId":"<productId>","title":"...","description":"...","tags":["..."],"category":"..."}'
node packages/mcp/dist/cli.js studio_scene_import_and_scrub '{"productId":"<productId>","scenes":[{"filePath":"./clean-hero.png","presetKey":"hero","prompt":"...","approved":true}]}'`;

const BRIDGE_CMD =
  'node /path/to/open-etsy-studio/packages/mcp/dist/cli.js wait --agent "Antigravity" --capabilities vision,image_gen';

export function AgentConnectPage({ status, onToast }: AgentConnectPageProps) {
  const [clientTab, setClientTab] = useState<"antigravity" | "claude" | "cursor" | "codex">(
    "antigravity",
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const snippet = buildMcpConfigJson("/path/to/open-etsy-studio", clientTab);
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

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Agent Setup</p>
          <h1 className="font-display text-2xl font-bold text-ink">
            Connect Your AI Agent & Clipper
          </h1>
          <p className="mt-1 text-sm text-muted">
            Zero API keys required. Connect Antigravity, Claude Code, Cursor, or Codex directly to
            your local SQLite Studio over MCP stdio or `studio-cli`.
          </p>
        </div>
        <Link to="/setup" className="btn-secondary min-h-[38px] text-xs">
          <RefreshCw size={13} aria-hidden="true" />
          <span>Re-open Setup Wizard</span>
        </Link>
      </header>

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
            onClick={() => void copy("bridge-cmd", BRIDGE_CMD)}
            className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
          >
            {copiedKey === "bridge-cmd" ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedKey === "bridge-cmd" ? "Copied" : "Copy wait command"}</span>
          </button>
        </div>
        <p className="text-xs text-muted">
          Say{" "}
          <code className="font-mono font-semibold text-ink">
            &quot;Run open-etsy-studio in live session mode&quot;
          </code>{" "}
          in Antigravity, Claude Code, or Cursor. The agent launches this server and parks a{" "}
          <code className="font-mono text-ink">wait</code> listener so every{" "}
          <strong>Generate Copy</strong> or <strong>Generate Scenes</strong> click wakes it
          automatically.
        </p>
        <pre className="overflow-x-auto rounded-control border-2 border-line bg-terminal-bg p-3 font-mono text-xs leading-relaxed text-terminal-fg">
          {BRIDGE_CMD}
        </pre>
      </section>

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
          Replace <code className="font-mono text-ink">/path/to/open-etsy-studio</code> with your
          local clone path.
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

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="card space-y-2 p-5">
          <div className="flex items-center gap-2">
            <HardDrive size={16} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-ink">Local Data Isolation</h2>
          </div>
          <p className="text-xs text-muted">
            Database, scrubbed photos, and contact sheets live strictly on your machine:
          </p>
          <code className="block break-all rounded-control border border-hair bg-bg px-2.5 py-2 font-mono text-[11px] text-ink">
            {status.dataDir}
          </code>
          <p className="text-xs text-muted">
            Server URL: <code className="font-mono text-ink">{status.serverUrl}</code>
          </p>
        </section>

        <section className="card space-y-2 p-5">
          <div className="flex items-center gap-2">
            <Chrome size={16} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-ink">Chrome Extension Clipper</h2>
          </div>
          <ol className="space-y-1 text-xs text-muted">
            <li>1. Visit <code className="font-mono text-ink">chrome://extensions</code> → Developer mode.</li>
            <li>2. Click <strong>Load unpacked</strong> → choose <code className="font-mono text-ink">extension/</code>.</li>
            <li>3. Refresh this Studio tab — pairing happens automatically with zero sign-in.</li>
          </ol>
        </section>
      </div>
    </div>
  );
}
