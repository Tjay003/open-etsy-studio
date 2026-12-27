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

- `pnpm install` — Install workspace dependencies (requires Node.js `>=22.5.0` and pnpm 9).
- `pnpm studio` — Start local server and auto-open `http://127.0.0.1:4321`.
- `pnpm dev` — Run `@open-etsy-studio/server` (`:4321`) and `@open-etsy-studio/web` (`:5173`) in parallel.
- `pnpm mcp` — Launch the stdio MCP server.
- `pnpm extension:check` — Syntax-check all 5 Chrome extension JS files with `node --check`.
- `pnpm check` — Run `lint`, `typecheck`, `extension:check`, `test`, and `build`.

## Grounded Agent Workflow

Follow this exact sequence whenever processing queued work from Open Etsy Studio (see also `.agents/skills/open-etsy-studio/SKILL.md`):

1. **Check status:** Call `studio_status` to confirm the local database path, active shop profile, and server health (also refreshes the agent heartbeat dot in the UI).
2. **List & claim a task:** Call `studio_tasks_list` and `studio_tasks_claim` to lock the next queued task (`copy`, `scenes`, `copy_and_scenes`, or `audit`) so parallel agents never double-work a product.
3. **Build visual evidence:** Call `studio_product_build_contact_sheet` for the product. This generates `contact-sheet.jpg` (up to 48 deduplicated supplier photo tiles) and returns paths to any pinned sizing/dimension images.
4. **Visually inspect EVERY image reference:** Open and inspect `contact-sheet.jpg` plus every pinned sizing image before writing copy or scene prompts. Ground all dimensions, materials, colors, counts, variations, and visible markings strictly in verified images and supplier notes—never invent specs.
5. **Save & self-polish listing copy:** Call `studio_draft_save` using the active shop's voice, formatting rules, description structure, banned language list, and policy footer. Inspect the returned **Etsy / Google / Pinterest SEO Scorecard** (tag slots, multi-word tags, title SEO, search snippet opener, category depth, zero AI clichés, evidence & depth, buyer clarity footer). **Self-polish once** if `score < 85` or any warning/failed check appears.
6. **Generate scenes (2-tier model):**
   - **Tier 1 — Agents WITH native image generation (e.g., Antigravity):**
     1. Call `studio_scene_prepare` to fetch the product reference photo path and shop slot blueprint (`DEFAULT_SCENE_SLOTS` / `ETSY_6_SCENE_SLOTS` or custom shop slots).
     2. Generate clean listing scenes using your native image generation tool, grounded strictly on the reference photo and slot prompt.
     3. Call `studio_scene_import_and_scrub` with `{ productId, scenes: [{ filePath, presetKey, prompt, altText, approved }] }`. Sharp strips EXIF/IPTC/XMP/C2PA metadata, records forensics, writes clean files to `./data/assets/`, and pushes a live SSE refresh to the user's browser.
   - **Tier 2 — Agents WITHOUT native image generation (e.g., Claude Code, Cursor, Codex):**
     1. Call `studio_scene_save_prompt_pack` to save a ready-to-paste **`$0` I2I Prompt Pack** mapped to the shop's slot blueprint.
     2. Tell the user the pack is ready in Studio's `Scenes & Prompts` tab so they can paste prompts into Flow, Gemini, or ChatGPT and drop the resulting images back into Studio's auto-scrubber dropzone.
7. **Update task status:** Call `studio_tasks_update` so the browser queue reflects completion (or error) live via SSE.

## Repository Rules

- Keep `./data/` local and gitignored. Never commit user photos, SQLite databases, or `server.json`.
- Never add Node-only imports (`sharp`, `node:sqlite`, `node:fs`) to `packages/web` or `packages/core/src/browser.ts`.
- Keep `extension/` strictly localhost-only (`localhost:4321`, `127.0.0.1:4321`, `localhost:5173`, `127.0.0.1:5173`) with zero remote SaaS origins.
- Always run `pnpm check` after code changes, and `pnpm extension:check` after touching `extension/*.js`.
- Keep `zod` compatible with `@modelcontextprotocol/sdk` (`^3.25.76` in `core`/`mcp`).
