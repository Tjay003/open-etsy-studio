# CLAUDE.md — Open Etsy Studio

Local-first, zero-API-key, agent-native Etsy Listing Studio. Everything runs locally on Node 22 (`node:sqlite` + Sharp + Hono + React 19) with all data stored inside `./data/`.

Read `AGENTS.md` and `.agents/skills/open-etsy-studio/SKILL.md` for full conventions and CLI fallbacks.

## Architecture Snapshot

- `packages/core` — SQLite (`node:sqlite`), Sharp EXIF/C2PA scrubber & 48-tile contact sheet builder, pricing/SEO/export domain logic (`@open-etsy-studio/core/browser`, `@open-etsy-studio/core/export`).
- `packages/server` — Hono API + SSE stream + browser UI server at `http://127.0.0.1:4321` (auto-opens browser on `pnpm studio`).
- `packages/mcp` — Stdio MCP server (`packages/mcp/dist/server.js`) + `studio-cli` fallback.
- `packages/web` — Vite 6 + React 19 + Tailwind CSS 3 UI (`:5173` in dev, bundled at `:4321`).
- `extension/` — MV3 Chrome Clipper (AliExpress 1-click/bulk + Universal Side Panel), auto-paired to localhost via `/api/extension/session` and `POST /api/extension/ingest` (`X-Studio-Token`).

## Quick Setup & Core Commands

- `pnpm setup` (`node scripts/setup.mjs`) — One-shot cross-platform setup & preflight doctor (`--check` verifies Node `>=22.5.0`, `pnpm`, local AI CLIs, and Chromium browsers).
- `pnpm flow` (`node scripts/flow-runner.mjs`) — Deterministic zero-token Google Flow automation.
- Built-in Multi-Provider Auto-Worker handles Copy, Prompt Packs, and Flow directly from the Studio UI (local CLIs `agy`/`claude`/`codex`/`gemini`/`opencode` or Gemini/Anthropic/OpenAI/Ollama APIs) with zero MCP config.

## Mandatory Agent Workflow

For **Live Session Mode** (*"run etsy listing studio"*): start the server (`pnpm studio` or `--no-open`), then arm `studio_tasks_wait` / `node packages/mcp/dist/cli.js wait --agent "<Name>" --capabilities vision,image_gen` (`pnpm bridge`). Browser clicks wake it immediately via `POST /api/agent/wait` (with SQLite poll fallback); process the task, stream updates via `studio_tasks_update`, and re-arm `wait`.

1. `studio_status` — Verify local server/DB health and active shop rules (updates live Agent Connected heartbeat).
2. `studio_tasks_list` → `studio_tasks_claim` (or `studio_tasks_wait` in Live Session Mode) — Claim the next queued task cleanly.
3. `studio_product_build_contact_sheet` — Build `contact-sheet.jpg` (up to 48 tiles) and retrieve pinned sizing images.
4. **Visually inspect** `contact-sheet.jpg` and every pinned sizing image before drafting. Never guess measurements, materials, variants, or text.
5. `studio_draft_save` — Draft copy honoring shop voice, banned language, formatting rules, and policy footer. Inspect the returned Etsy/Google/Pinterest SEO scorecard; **self-polish once** if score `< 85` or any warning/check fails.
6. **Scene generation:**
   - **Tier 1 (agents WITH native image gen, e.g. Antigravity with Nano Banana 3):** `studio_scene_prepare` → generate clean scenes grounded on the product reference photo & slot blueprint → `studio_scene_import_and_scrub` (Sharp strips EXIF/C2PA & pushes live SSE to the browser).
   - **Tier 2 (agents WITHOUT native image gen, e.g. Claude Code / Cursor):** `studio_scene_save_prompt_pack` (saves a `$0` I2I Prompt Pack so the user pastes into Flow/Gemini/ChatGPT and drops results into Studio's auto-scrubber).

## Verification & Safety

- Run `pnpm check` (`lint`, `typecheck`, `extension:check`, `test`, `build`) after edits.
- Never commit `./data/`, `.env*`, or user product assets.
- Never introduce cloud SaaS endpoints, API keys, Docker dependencies, or Node-only imports in `packages/web`.
