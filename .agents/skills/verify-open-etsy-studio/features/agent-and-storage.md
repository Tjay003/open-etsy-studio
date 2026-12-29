# Agent and storage

The Agent & Storage page (`/agent`) shows the live AI agent heartbeat, local working/export folder paths, ready-to-copy Live Session Bridge and MCP configuration snippets, `studio-cli` fallback commands, and Chrome Extension Clipper instructions.

## Sub-features

- **Live Agent Status:** displays connection status and heartbeat for a paired agent or bridge listener (`AgentConnectPage.tsx`).
- **Local Storage & Processing Folders:** displays the active `dataDir` and optional `exportDir`, plus folder picker and apply controls backed by `/api/storage/inspect`, `/api/storage/pick-folder`, and `/api/storage/config`.
- **Live Session Mode & MCP Snippets:** tabbed copyable configs for Antigravity, Claude Code, Cursor, and Codex, plus the `studio-cli` fallback command.
- **Chrome Extension Clipper:** setup instructions and token pairing notes for the local MV3 extension.
- **Re-open Setup Wizard:** link back to `/setup`.

## How to get to it (user POV)

Open the sidebar, click `Show Setup Tabs` (if collapsed), and click `Agent & Storage` to navigate to `/agent`.

## Driving it with verify-studio.mjs

Preconditions: isolated server running via `verify-studio.mjs launch`, `doctor` reporting `"ok": true`, and setup completed (`Skip setup` on `/setup`).

Run `browser-run` with:
1. `{ "action": "goto", "path": "/agent" }`
2. `{ "action": "waitText", "text": "Connect Your AI Agent & PC Folders" }`
3. `{ "action": "scroll", "y": 600 }`
4. `{ "action": "assertVisible", "name": "Copy wait command" }`
5. `{ "action": "screenshot", "file": "agent-and-storage.png" }`
6. `{ "action": "snapshot", "file": "agent-and-storage.json" }`

## Gotchas

- **Do not apply or migrate storage folders during routine verification:** `POST /api/storage/config` writes to the user's global `~/.open-etsy-studio/config.json`.
- **Native folder picker:** `Browse…` opens Windows `FolderBrowserDialog`, which headless Chrome cannot click.
- **Extension UI:** Chrome extension popup/sidepanel UI cannot be driven inside headless CDP; validate syntax with `pnpm extension:check` instead.
