# AGENTS.md — Open Etsy Studio

Open Etsy Studio is a **zero-API-key, local-first, agent-native** Etsy Listing Studio. All data, SQLite databases, supplier photos, contact sheets, and scrubbed listing scenes live on the user's machine under `./data/` (or `$OPEN_ETSY_STUDIO_DATA_DIR`).

## Architecture

| Package / Folder | Responsibility |
| --- | --- |
| `packages/core` | Domain logic, SQLite persistence via Node 22 built-in `node:sqlite`, Sharp EXIF/C2PA scrubber, metadata forensics, 48-tile contact sheet builder, and browser-safe exports (`@open-etsy-studio/core/browser`, `@open-etsy-studio/core/export`). |
| `packages/server` | Local Hono HTTP server + SSE live event stream + static UI host on `http://127.0.0.1:4321` (auto-opens the user's browser on `pnpm studio`). |
| `packages/mcp` | Stdio MCP server (`packages/mcp/dist/server.js`) exposing `studio_*` tools to AI agents, plus `studio-cli` fallback for shell-only workflows. |
| `packages/web` | Vite 6 + React 19 + Tailwind CSS 3 browser UI (`My Products`, `Studio`, `Photo Cleaner`, `Shop Rules`, `Agent Setup`, and 5-step Setup Wizard). Uses relative `/api/*` calls and live SSE updates. |
| `extension/` | MV3 Chrome Extension Clipper (AliExpress 1-click/bulk queue + Universal Side Panel Clipper for any site). Auto-pairs with `http://localhost:4321` / `http://127.0.0.1:4321` via `/api/extension/session` and ingests via `POST /api/extension/ingest` with `X-Studio-Token`. |

No Docker, no Supabase, no cloud bill, and no LLM/image API keys are required.

## Core Commands

- `pnpm setup` (`node scripts/setup.mjs`) — One-shot cross-platform setup & preflight doctor (use `--check` to verify Node `>=22.5.0`, `pnpm`, AI CLIs, and browsers without installing/starting).
- `pnpm install` — Install workspace dependencies (requires Node.js `>=22.5.0` and pnpm 9).
- `pnpm build` — Compile all workspace packages (required before `pnpm studio`, `pnpm mcp`, or `pnpm bridge`).
- `pnpm studio` — Start local server and auto-open `http://127.0.0.1:4321`.
- `pnpm bridge` — Park a Live Session Bridge listener (`node packages/mcp/dist/cli.js wait`) that wakes on browser clicks via `POST /api/agent/wait`.
- `pnpm flow` — Run deterministic zero-token Google Flow automation (`node scripts/flow-runner.mjs`).
- `pnpm dev` — Run `@open-etsy-studio/server` (`:4321`) and `@open-etsy-studio/web` (`:5173`) in parallel.
- `pnpm mcp` — Launch the stdio MCP server (16 `studio_*` tools including `studio_tasks_wait`).
- `pnpm extension:check` — Syntax-check all 5 Chrome extension JS files with `node --check`.
- `pnpm check` — Run `lint`, `build`, `typecheck`, `extension:check`, and `test`.

## Live Session Bridge & Built-in Auto-Worker

Open Etsy Studio supports two ways to execute queued tasks:
- **Built-in Multi-Provider Auto-Worker (zero MCP config):** Runs Copy, `$0` I2I Prompt Packs, and zero-token Google Flow (`scripts/flow-runner.mjs`) directly from the server using local AI CLIs (`agy`, `claude`, `codex`, `gemini`, `opencode`) or direct APIs (Gemini, Anthropic, OpenAI, Ollama).
- **Live Session Bridge Mode** — when the user asks to **"run etsy listing studio"** (two-way Browser ↔ Agent mode):
1. Ensure built (`pnpm build` if `dist/` is missing) and launch the server in the background (`pnpm studio` or `node packages/server/dist/cli.js --no-open`).
2. Start the blocking bridge listener in the background via `studio-cli wait` (`node packages/mcp/dist/cli.js wait --agent "<AgentName>" --capabilities vision,image_gen`) or MCP `studio_tasks_wait`. It parks on `POST /api/agent/wait` (with SQLite poll fallback) and flips the UI to **Live Session Listening**.
3. Whenever a browser click queues a task, the listener wakes immediately and auto-claims it. **Per-Product Fresh Subagent Rule (Mandatory):** the parent session acts strictly as a lean **Live Session Coordinator** and MUST spawn a **fresh subagent per product** (`invoke_subagent` with `TypeName: "self"`, `Model: "flash"` for fast 2–3 turn Phase A copy/prompt workers, e.g. role `Product #001 Worker`, or `Shop Theme Analyzer` for `shop.analyze_theme` / `shop.analyze_slot_theme` tasks) so every product runs with isolated, clean context and zero cross-product carryover. For fast Phase A execution, workers should finish in ≤3 turns: (1) load compact `prepare_bundle`, (2) inspect `contact-sheet.jpg` (+ sizing chart only if text is illegible), (3) save `studio_draft_save` + crisp `studio_scene_save_prompt_pack` + `studio_tasks_update` in a single combined call. Keep slot prompts crisp (2–4 sentences, ~400–650 chars) so `00-all-in-one-prompt.txt` stays ~4–4.8 KB, and include `analysis` + `flowTileNumber` + distinct clean `tileNumber`s so Flow bundles up to 8 clean angles (`00-reference-main` + `01..07-reference-angle`). The subagent marks `completed` (or `failed`, or `45%` waiting for the pooled `flow-runner.mjs` run), and returns a short summary. Immediately **re-arm `wait`** after dispatching (max 3 concurrent product workers).

## Grounded Agent Workflow

Follow this exact sequence whenever processing queued work from Open Etsy Studio (see also `.agents/skills/open-etsy-studio/SKILL.md`). Always run each product inside its own fresh subagent (and keep the parent session as a lightweight coordinator):

1. **Check status:** Call `studio_status` to confirm the local database path, active shop profile, and server health (also refreshes the agent heartbeat dot in the UI).
2. **List & claim a task:** Call `studio_tasks_list` and `studio_tasks_claim` (or let `studio_tasks_wait` auto-claim in Live Session Mode) to lock the next queued task (`copywriting.create`, `copywriting.tweak`, `scene.generate`, `scene.prompts`, `listing.audit`, or `listing.full`) so parallel agents never double-work a product.
3. **Load context & build visual evidence (1 call preferred):** Call `studio_product_prepare_bundle` for the product (preferred 1-call loader returning `product`, `shopRules`, cached `contactSheet`, `referenceImage`, `sizingImages`, `latestDraft`, `promptPack`, `variants`, `expectedSceneCount`, and `missingSlotIds`). Alternatively call `studio_product_build_contact_sheet` directly. This generates/reuses `contact-sheet.jpg` (up to 48 deduplicated supplier photo tiles) and returns paths to any pinned sizing/dimension images.
4. **Visually inspect EVERY image reference:** Open and inspect `contact-sheet.jpg` plus every pinned sizing image before writing copy or scene prompts. Ground all dimensions, materials, colors, counts, variations, and visible markings strictly in verified images and supplier notes—never invent specs.
5. **Save & self-polish listing copy:** Call `studio_draft_save` using the active shop's voice, formatting rules, description structure, banned language list, and policy footer. Inspect the returned **Etsy / Google / Pinterest SEO Scorecard** (tag slots, multi-word tags, title SEO, search snippet opener, category depth, zero AI clichés, evidence & depth, buyer clarity footer). **Self-polish once** if `score < 85` or any warning/failed check appears.
6. **Generate scenes (2-tier model):**
   - **Tier 1 — Agents WITH native image generation (e.g., Antigravity with Nano Banana 3):**
     1. Call `studio_scene_prepare` to fetch the product reference photo path and shop slot blueprint (`DEFAULT_SCENE_SLOTS` / `ETSY_6_SCENE_SLOTS` or custom shop slots).
     2. Generate clean listing scenes using your native image generation tool, grounded strictly on the reference photo and slot prompt.
     3. Call `studio_scene_import_and_scrub` with `{ productId, scenes: [{ filePath, presetKey, prompt, altText, approved }] }`. Sharp strips EXIF/IPTC/XMP/C2PA metadata, records forensics, writes clean files to `./data/assets/`, and pushes a live SSE refresh to the user's browser.
   - **Tier 2 — Agents WITHOUT native image generation (e.g., Claude Code, Cursor, Codex):**
     1. Call `studio_scene_save_prompt_pack` to save a ready-to-paste **`$0` I2I Prompt Pack** mapped to the shop's slot blueprint.
     2. Tell the user the pack is ready in Studio's `Scenes & Prompts` tab so they can paste prompts into Flow, Gemini, or ChatGPT and drop the resulting images back into Studio's auto-scrubber dropzone.
   - **Flow automation (`scene.flow` tasks):** Run deterministic `scripts/flow-runner.mjs` FIRST (0 LLM browser tokens). Escalate to `/browser` ONLY if `flow-runner.mjs` returns `ui_drift` or `partial`.
7. **Update task status:** Call `studio_tasks_update` so the browser queue reflects completion (or error) live via SSE.

## Repository Rules

- Keep `./data/` local and gitignored. Never commit user photos, SQLite databases, or `server.json`.
- Never add Node-only imports (`sharp`, `node:sqlite`, `node:fs`) to `packages/web` or `packages/core/src/browser.ts`.
- Keep `extension/` strictly localhost-only (`localhost:4321`, `127.0.0.1:4321`, `localhost:5173`, `127.0.0.1:5173`) with zero remote SaaS origins.
- Always run `pnpm check` after code changes, and `pnpm extension:check` after touching `extension/*.js`.
- Keep `zod` compatible with `@modelcontextprotocol/sdk` (`^3.25.76` in `core`/`mcp`).
