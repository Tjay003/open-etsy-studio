# Open Etsy Studio

**Free, local-first, agent-native Etsy Listing Studio — no API keys, no Docker, no cloud bill.**

Stop paying per-listing SaaS fees or wiring fragile OpenAI/Anthropic billing keys into yet another dashboard. **Open Etsy Studio** runs completely locally on Node.js 22 (`node:sqlite` + Sharp + Hono + React 19), stores every asset in `./data/`, and connects directly over **MCP** to the AI agent you already use — **Antigravity**, **Claude Code**, **Cursor**, or **Codex**.

---

## For AI Agents: One-Shot Setup

Paste this prompt straight into **Antigravity**, **Claude Code**, **Cursor**, **Codex**, or **Gemini CLI**:

```text
Clone https://github.com/Tjay003/open-etsy-studio and run node scripts/setup.mjs to set it up and start Studio for me.
```

Using **ChatGPT** or **Claude Web** (no local shell)? Run this 3-line command in your terminal instead:

```bash
git clone https://github.com/Tjay003/open-etsy-studio.git
cd open-etsy-studio
node scripts/setup.mjs
```

Already cloned the repo? Run this single cross-platform command (zero external dependencies — checks Node.js `>=22.5.0`, pnpm, local AI CLIs, Chromium browsers, installs, builds, and launches Studio):

```bash
node scripts/setup.mjs
```

Preflight doctor only (exits `0` when Node.js `>=22.5.0` and `pnpm` are ready):

```bash
node scripts/setup.mjs --check
```

Useful flags: `--skip-install`, `--skip-build`, `--no-open`, `--port <num>`.

### Platform Support Matrix

| Environment | One-Shot Setup | Built-in Auto-Worker | MCP / Live Session Bridge |
| --- | --- | --- | --- |
| **Local Agents** (Antigravity, Claude Code, Cursor, Codex, Gemini CLI, OpenCode) | Yes (`node scripts/setup.mjs`) | Yes (runs copy, prompts & Flow locally) | Yes (stdio MCP or `studio-cli`) |
| **Claude Desktop / Cowork** | No shell — run `pnpm setup` locally first | Yes (once server is running) | Yes (stdio MCP in Desktop config) |
| **Web Chats** (ChatGPT / Claude / Gemini web) | No local filesystem access | Manual dropzone / copy-paste | No (use `$0` I2I Prompt Packs + auto-scrubber) |

> **2 Optional Human-Only Steps:**
> 1. **Google Flow 1-time sign-in** — sign into your Google account once inside the dedicated Flow browser profile (`pnpm flow`) for zero-token scene generation.
> 2. **Chrome Extension load** — load `extension/` unpacked in `chrome://extensions` (Developer mode) to enable 1-click AliExpress & universal page clipping.

---

## Feature Highlights

| Feature | What You Get |
| --- | --- |
| **Built-in Multi-Provider Auto-Worker** | Runs listing Copy, `$0` I2I Prompts, and Google Flow scene generation directly from the Studio UI — **zero MCP config required**. Works with local AI CLIs (`agy`, `claude`, `codex`, `gemini`, `opencode`) **or** direct APIs (Gemini, Anthropic, OpenAI, Ollama). |
| **Zero-Token Google Flow Automation** | Deterministic Playwright runner (`scripts/flow-runner.mjs` / `pnpm flow`) drives Google Flow in your signed-in Chromium profile with 0 LLM browser tokens and automatically imports/scrubs finished scenes. |
| **Adaptive Image Pyramid** | Builds tiered resolution references and a deduplicated 48-tile Sharp `contact-sheet.jpg` plus full-res pinned sizing charts so vision models and agents ground every measurement, color, and count accurately without blowing token budgets. |
| **Native Agent Vision & Image Gen (`$0` I2I Fallback)** | Agents with native image gen (like Antigravity) prepare, generate, import, and scrub scenes automatically. Agents without native image gen save a ready-to-paste **`$0` I2I Prompt Pack** for Google Flow, Gemini, or ChatGPT. |
| **Sharp EXIF / C2PA Scrubber + Forensics** | Strips EXIF, IPTC, XMP, and C2PA/AI provenance metadata from every uploaded or generated photo and shows a before/after forensics audit. |
| **Etsy / Google / Pinterest SEO Scorecard** | Live 8-check quality scorer (13 tag slots, multi-word tags, title SEO, search-snippet opener, category depth, zero AI clichés, evidence depth, buyer clarity footer) with automatic self-polish loop when score `< 85`. |
| **Multi-Shop Rules & Pricing Markup** | Manage multiple Etsy shops with independent voice, banned phrases, policy footer, scene slot blueprints, markup multipliers, and rounding rules (`none`, `.99`, `.95`, whole dollar). |
| **Listed Tracker** | One-click `Posted on Etsy` status tracking across Catalog and Studio Focus View, preserving live status even after draft updates. |
| **Browser ZIP + `listing.xlsx` Export** | Client-side ZIP bundle export with ordered clean photos, resolved alt texts, and formatted `listing.xlsx` spreadsheet — no server bottleneck. |
| **Chrome Extension Clipper** | MV3 extension with 1-click AliExpress harvesting, background bulk URL queue, and a Universal Side Panel Clipper for any website (`Ctrl+V` screenshot paste, drag/drop, star ref, pin sizing charts). Auto-pairs on `localhost:4321`. |
| **Live SSE Browser UI + 6-Step Setup Wizard** | Warm light-mode React 19 UI with real-time Server-Sent Events (agent task queue, live heartbeat badge, instant scrubbed scene updates) and a guided 6-step onboarding wizard. |

---

## Architecture

```mermaid
flowchart LR
    Ext["Chrome Extension Clipper (MV3)"] -->|"/api/extension/session & /ingest (X-Studio-Token)"| Server
    Web["React 19 Studio UI (packages/web)"] <-->|"REST /api/* & Live SSE"| Server["Hono Server (packages/server :4321)"]
    Agent["AI Agent (Antigravity / Claude Code / Cursor / Codex)"] <-->|"stdio MCP or studio-cli"| MCP["MCP Server (packages/mcp)"]
    Server --> Core["@open-etsy-studio/core (node:sqlite + Sharp)"]
    MCP --> Core
    MCP -.->|"POST /api/internal/notify"| Server
    Core --> Data["Local ./data/ (SQLite + scrubbed assets)"]
```

---

## Quickstart

**Requirements:** [Node.js 22.5+](https://nodejs.org/) and [pnpm 9](https://pnpm.io/) (no Docker, no Postgres, no Redis, no API keys).

```bash
git clone https://github.com/Tjay003/open-etsy-studio.git
cd open-etsy-studio
pnpm install
pnpm build
pnpm studio
```

`pnpm studio` starts the local server on **`http://127.0.0.1:4321`** and **automatically opens your browser** to the 6-step Setup Wizard!

> **Developer mode:** run `pnpm dev` to develop `packages/server` (`:4321`) and `packages/web` (`:5173`) with hot reload.

---

## Live Session Bridge (Browser ↔ Agent)

Say **`"run etsy listing studio"`** in Antigravity, Claude Code, Cursor, or Codex to link your open browser directly to your live agent session:

1. Your agent starts the local server (popping open `http://127.0.0.1:4321`) and parks a blocking listener:
   ```bash
   pnpm bridge -- --agent "Antigravity" --capabilities vision,image_gen
   # or directly:
   node packages/mcp/dist/cli.js wait --agent "Antigravity" --capabilities vision,image_gen
   ```
2. The Studio sidebar flips to a pulsing green **Live Session** badge and buttons switch from *Queue* to **Generate Copy** / **Generate Scenes**.
3. Clicking any AI action wakes the waiting agent instantly via `POST /api/agent/wait` (with SQLite poll fallback). In Antigravity, scenes are generated natively with **Nano Banana 3** (zero API key), EXIF/C2PA-scrubbed with Sharp, and streamed straight back into the open browser tab — then the listener re-arms for your next click.

---

## Connect Your AI Agent (Auto-Worker or MCP Setup)

**No MCP required to get started:** Open Etsy Studio ships a **Built-in Multi-Provider Auto-Worker** that dispatches queued Copy, Prompt Pack, and Google Flow jobs directly from the browser UI using either:
- **Local AI CLIs** already installed on your machine (`agy`, `claude`, `codex`, `gemini`, `opencode`), or
- **Direct API providers** (Gemini, Anthropic, OpenAI, or local Ollama).

If you prefer **two-way MCP / Live Session Bridge** control inside your IDE or coding agent, first build the packages so `packages/mcp/dist/server.js` exists:

```bash
pnpm build
```

Replace `/path/to/open-etsy-studio` below with your absolute repo path. Optionally pass `"OPEN_ETSY_STUDIO_DATA_DIR"` in `env` if you store data outside `./data/`.

### Antigravity

Add to your Antigravity MCP config (`~/.gemini/antigravity/mcp_config.json` or project MCP settings):

```json
{
  "mcpServers": {
    "open-etsy-studio": {
      "command": "node",
      "args": ["/path/to/open-etsy-studio/packages/mcp/dist/server.js"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add open-etsy-studio -- node /path/to/open-etsy-studio/packages/mcp/dist/server.js
```

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "open-etsy-studio": {
      "command": "node",
      "args": ["/path/to/open-etsy-studio/packages/mcp/dist/server.js"]
    }
  }
}
```

### Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.open-etsy-studio]
command = "node"
args = ["/path/to/open-etsy-studio/packages/mcp/dist/server.js"]
```

### `studio-cli` Fallback (No MCP)

Every core operation is also callable directly from the terminal via the bundled CLI:

```bash
node /path/to/open-etsy-studio/packages/mcp/dist/cli.js list
node /path/to/open-etsy-studio/packages/mcp/dist/cli.js studio_status
node /path/to/open-etsy-studio/packages/mcp/dist/cli.js studio_tasks_list '{"status":"queued"}'
```

### Two-Tier Scene Generation

- **Tier 1 (Agents WITH native image gen — e.g., Antigravity):** Calls `studio_scene_prepare` → generates clean scenes grounded on the product reference photo and shop slot blueprint → calls `studio_scene_import_and_scrub` (Sharp strips EXIF/C2PA and pushes live SSE updates straight to the browser).
- **Tier 2 (Agents WITHOUT native image gen — e.g., Claude Code, Cursor, Codex):** Calls `studio_scene_save_prompt_pack` to save a **`$0` I2I Prompt Pack** in Studio's `Scenes & Prompts` tab. Copy prompts into Flow, Gemini, or ChatGPT, then drag-and-drop results back into Studio's batch auto-scrubber.

The portable agent skill lives at [`.agents/skills/open-etsy-studio/SKILL.md`](./.agents/skills/open-etsy-studio/SKILL.md) alongside [`AGENTS.md`](./AGENTS.md) and [`CLAUDE.md`](./CLAUDE.md).

---

## Chrome Extension Clipper Install

1. Open Chrome and navigate to `chrome://extensions`.
2. Toggle **Developer mode** ON (top right).
3. Click **Load unpacked** and select the `extension/` folder inside this repository.
4. Visit **`http://127.0.0.1:4321`** (or `http://localhost:4321`) while Open Etsy Studio is running — the bridge script auto-pairs your local token and shop profiles with zero login screens.
5. On **AliExpress** product pages, use the floating pill or popup for 1-click and bulk URL queue harvesting. On **any other website**, open the **Universal Clipper Side Panel** (click `◧ Clipper` or right-click → *Clip to Open Etsy Studio*) to scan specs, paste `Ctrl+V` screenshots, star your reference photo, pin sizing charts (`📐`), and send directly into your local Studio.

---

## Privacy & Local Data Isolation

- **100% local:** SQLite database, product images, contact sheets, and scrubbed scenes live exclusively in `./data/` (which is **gitignored** by default).
- **Zero telemetry:** No analytics, no crash reporters, no remote SaaS calls, and no account sign-in.
- **Localhost pairing only:** The Chrome extension allowlist is restricted strictly to `localhost:4321`, `127.0.0.1:4321`, `localhost:5173`, and `127.0.0.1:5173` using a per-install random `X-Studio-Token`.

---

## Troubleshooting

- **Node `< 22.5` error (`node:sqlite` not found):** `node:sqlite` requires **Node.js 22.5+**. Install or switch to Node 22 LTS from [nodejs.org](https://nodejs.org/), then re-run `node scripts/setup.mjs`.
- **Missing `pnpm`:** Enable Corepack and activate pnpm 9: `corepack enable && corepack prepare pnpm@9.15.4 --activate` (or install globally via `npm install -g pnpm@9`).
- **Google Flow 1-time sign-in:** Open **Agent & Storage** in the Studio UI and click **Connect Google Flow** to sign into your Google account once inside the dedicated Chromium profile.
- **No local AI CLI installed:** Open **Agent & Storage** and add a free Gemini API key, an OpenAI/OpenRouter key, or a local Ollama URL — the built-in Auto-Worker runs without any CLI installed.
- **Chrome Extension out of date after pulling updates:** Open `chrome://extensions` and click the **refresh (↻)** icon on the Open Etsy Studio extension card.

---

## Verification

Run the full CI check locally:

```bash
pnpm check
```

This runs ESLint, TypeScript typechecking across all workspaces, `node --check` on all 5 Chrome extension scripts, Vitest unit/integration tests, and production builds.

## License

[MIT](./LICENSE) © 2026 Tjay003 / Open Etsy Studio contributors
