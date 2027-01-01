# Agent and storage

The Agent & Storage page (`/agent`) configures the Built-in Multi-Provider Auto-Worker, Google Flow browser automation, live AI agent heartbeat, local working/export folder paths, ready-to-copy Live Session Bridge and MCP configuration snippets, `studio-cli` fallback commands, and Chrome Extension Clipper instructions.

## Sub-features

- **Live Agent Status:** displays connection status (`Live Session Listening`, `Agent Connected`, or `Waiting for Agent Heartbeat`), active listener/agent name, capability pills, and DB counts (`products`, `drafts`, `active/queued`) (`AgentConnectPage.tsx`).
- **AI Copy & Prompt Engine (`Universal Multi-Provider Worker`):** loads `GET /api/worker/status` with `Auto-Worker ON`/`OFF` toggle, `Test Active` (`POST /api/worker/test`), **Speed Profile** (`Fast (Low)`, `Balanced`, `Max Quality`), **Image Scan Mode** (`Adaptive + Detail`, `Adaptive Sheet`, `Full Tile Zoom`), **Active Provider Mode** grid (`Auto (Smart Failover)`, local CLIs `agy`/`claude`/`codex`/`gemini`/`opencode`, direct APIs `gemini_api`/`openai_compatible`/`anthropic_api`, and `MCP Bridge Only`), and collapsible `Configure Direct API / Ollama` drawer with `Save Provider Settings` (`POST /api/worker/config`).
- **Google Flow Status Bar:** calls `GET /api/flow/status` on mount (polls every 2.5s while `loginInProgress`), shows `Google Flow Ready` / `Google Flow not signed in` / `Google Flow status unavailable`, a `Google Flow browser` `<select>` (`auto`/`brave`/`chrome`/`edge` via `POST /api/flow/browser`), `Open Flow Tab` link, conditional `Check Session` (`POST /api/flow/verify` when `profileInitialized && !loginInProgress`), 1-click `Connect Google Flow` / `Reconnect Flow` (`POST /api/flow/login`), `lastLoginError`, and a conditional `role="alert"` rate-limit banner with `Dismiss` (`POST /api/flow/clear-limit`).
- **Local Storage & Processing Folders:** loads `GET /api/storage/config`, displays active `configPath`, `dataDirSource`, `dataDir`, and optional `exportDir`, plus folder picker and apply controls backed by `/api/storage/inspect`, `/api/storage/pick-folder`, and `/api/storage/config`.
- **Live Session Mode & MCP Snippets:** tabbed copyable configs for Antigravity, Claude Code, Cursor, and Codex, plus the `studio-cli` fallback command.
- **Chrome Extension Clipper:** setup instructions noting automatic zero-sign-in localhost pairing (no pairing token is displayed on the page).
- **Re-open Setup Wizard:** link back to `/setup`.

## How to get to it (user POV)

Open the sidebar, click `Show Setup Tabs` (if collapsed), and click `Agent & Storage` to navigate to `/agent`.

## Driving it with verify-studio.mjs

Preconditions: isolated server running via `verify-studio.mjs launch`, `doctor` reporting `"ok": true`, and setup completed (`Skip setup` on `/setup`).

Run `browser-run` with:
```json
[
  { "action": "goto", "path": "/agent" },
  { "action": "waitText", "text": "Connect Your AI Agent & PC Folders" },
  { "action": "assertVisible", "name": "Universal Multi-Provider Worker" },
  { "action": "clickButton", "name": "Configure Direct API / Ollama", "exact": true },
  { "action": "waitText", "text": "Save Provider Settings" },
  { "action": "clickButton", "name": "Hide API / Ollama Setup", "exact": true },
  { "action": "waitText", "text": "Google Flow not signed in" },
  { "action": "assertVisible", "name": "Connect Google Flow" },
  { "action": "assertVisible", "name": "Open Flow Tab" },
  { "action": "scroll", "y": 900 },
  { "action": "assertVisible", "name": "Copy wait command" },
  { "action": "clickButton", "name": "Claude Code", "exact": true },
  { "action": "screenshot", "file": "agent-and-storage.png", "fullPage": true },
  { "action": "snapshot", "file": "agent-and-storage.json" }
]
```

## Gotchas

- **Do not click `Connect Google Flow` / `Reconnect Flow` or `Check Session` during headless verification:** `POST /api/flow/login` opens a visible Chrome/Brave/Edge window and writes `<dataDir>/flow-brave-profile`, `<dataDir>/flow-edge-profile`, or `<dataDir>/flow-chrome-profile` depending on the selected/detected browser.
- **Do not apply or migrate storage folders during routine verification:** `POST /api/storage/config` writes to the user's global `~/.open-etsy-studio/config.json`.
- **Native folder picker:** `Browse…` opens Windows `FolderBrowserDialog`, which headless Chrome cannot click.
- **Extension UI:** Chrome extension popup/sidepanel UI cannot be driven inside headless CDP; validate syntax with `pnpm extension:check` instead.
- `assertVisible` checks `button, a, [role="button"], h1, h2, h3, [role="status"]`; use `waitText` for non-role status labels such as `Google Flow not signed in`.
