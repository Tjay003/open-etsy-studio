---
name: open-etsy-studio
description: Process queued Etsy listing tasks locally in Open Etsy Studio using MCP tools or studio-cli fallback — inspect 48-tile contact sheets and sizing charts, draft & self-polish SEO-scored listing copy, and generate or save $0 I2I scene prompt packs with automatic Sharp EXIF/C2PA scrubbing.
---

# Open Etsy Studio — Agent Execution Skill

Use this skill whenever the user asks you to run the Open Etsy Studio queue, write/audit Etsy listing copy, build product contact sheets, generate listing scene photos, or prepare a `$0` I2I scene prompt pack.

Everything runs **locally** on the user's machine (`./data/` or `$OPEN_ETSY_STUDIO_DATA_DIR`). Zero cloud API keys and zero Docker are needed.

## Live Session Mode ("Run Etsy Listing Studio")

When the user says **"run etsy listing studio"** or **"run open-etsy-studio in live session mode"**, connect this agent session directly to the browser UI so every button click wakes you up automatically:

1. **Ensure built & start local server in the background:**
   - If `packages/server/dist/cli.js` is missing, run `pnpm build` first.
   - Start `pnpm studio` in the background (or `node packages/server/dist/cli.js --no-open` in headless environments). The browser opens at `http://127.0.0.1:4321`.
2. **Arm the Live Session Bridge waiter:**
   - Run `node packages/mcp/dist/cli.js wait --agent "<AgentName>" --capabilities vision,image_gen` in the background (or call MCP `studio_tasks_wait`).
   - While parked, the server shows a pulsing green **Live Session Listening** badge and buttons switch to **Generate Copy** / **Generate Scenes**.
3. **Per-Product Fresh Subagent Isolation (Mandatory), then re-arm:**
   - The main session acts strictly as a lean **Live Session Coordinator** — never process multiple products directly in the main chat context.
   - When the waiter returns `status: "task"`, spawn a **fresh subagent per product** (`invoke_subagent` with `TypeName: "self"`, `Model: "flash"` for fast 2–3 turn Phase A copy/prompt workers, distinct role e.g. `Product #001 Worker`, or `Shop Theme Analyzer` for `shop.analyze_theme` / `shop.analyze_slot_theme`) passing the claimed `task`, `product`, and `shop` metadata.
   - **Fast Phase A Worker Pattern (≤3 turns):** (1) load compact `studio_product_prepare_bundle`, (2) inspect `contact-sheet.jpg` (+ sizing chart only if text is illegible on the sheet), (3) save `studio_draft_save` + `studio_scene_save_prompt_pack` + `studio_tasks_update` in one combined script call.
   - That fresh subagent executes the full grounded workflow below (streaming progress steps via `studio_tasks_update`), generates/scrubs scenes with native image generation via `studio_scene_import_and_scrub` (in Antigravity, **Nano Banana 3**), marks the task `completed` (or `failed` with `errorMessage`), and returns a concise summary.
   - **Immediately re-arm the waiter** after dispatching so the next click wakes you automatically (cap at 3 concurrent product workers).
   - If the waiter returns `status: "timeout"`, re-arm it silently while the session is active or inform the user it paused.

## Grounding Rules (Non-Negotiable)

- **Fresh context per product:** Always process each product task inside its own fresh subagent so specs, dimensions, colors, and shop rules never bleed across products.

- **Inspect before writing:** Always view `contact-sheet.jpg` and every pinned sizing/dimension image before drafting titles, descriptions, tags, or scene prompts.
- **No hallucinated specs:** Every material, dimension, weight, variant count, color, or included accessory must come strictly from verified supplier photos, sizing charts, or product notes. If something is unreadable, omit it or note it as unverified.
- **Respect shop rules:** Always follow the active shop's `voice`, `brand_profile`, `seo_rules`, `formatting_rules`, `description_structure`, `banned_language`, and `policy_footer`.
- **Zero AI clichés:** Avoid filler phrases like "elevate your space", "timeless elegance", "game-changer", "must-have", "perfect addition", "stunning piece", "transform your home", "unparalleled", or "exquisite craftsmanship".
- **Scrub every generated photo:** Never bypass `studio_scene_import_and_scrub` — all scenes must pass through Sharp EXIF/IPTC/XMP/C2PA stripping and forensics verification.

## Step-by-Step Workflow (MCP Tools)

### 1. Check Studio Status & Active Shop
Call `studio_status`.
- Confirm database connectivity, `dataDir`, `activeShopId`, active shop rules, and live task counts.
- If multiple shops exist and the user specifies one, note its `shopId` before listing tasks.

### 2. List & Claim Queued Work
1. Call `studio_tasks_list` (optionally filtered by `status: "queued"` and `shopId`).
2. Call `studio_tasks_claim` for the task you are taking (or use `studio_tasks_wait` in Live Session Mode to auto-claim on arrival). Task kinds: `copywriting.create`, `copywriting.tweak`, `scene.generate`, `scene.prompts`, `listing.audit`, `listing.full`.
3. Keep the browser UI live by reporting progress/completion via `studio_tasks_update` as you work through each product.

### 3. Load Bundle & Visually Inspect Contact Sheet
1. Prefer `studio_product_prepare_bundle` with `{ productId }` — it loads `product`, `shopRules`, cached `contactSheet`, `referenceImage`, `sizingImages`, `latestDraft`, `promptPack`, `variants`, `expectedSceneCount`, and `missingSlotIds` in 1 call (pass `forceRebuildContactSheet: true` only when supplier images changed). Fallback: `studio_product_build_contact_sheet`.
2. Open the returned contact sheet (`.../evidence/contact-sheet.jpg`, up to 48 deduplicated tiles) using your image viewing / file inspection tool.
3. Also open every image listed in `sizingImages` at full resolution so measurement tables, diagrams, and text labels are read accurately.

### 4. Draft Copy & Self-Polish with SEO Scorecard
1. Write grounded Etsy listing copy matching the shop's rules:
   - **Title:** Clear, front-loaded buyer search phrase, max 140 chars, readable on Etsy, Google Shopping, and Pinterest.
   - **Tags:** Exactly **13 multi-word tags**, each **≤ 20 characters**, valid Etsy characters, zero duplicates.
   - **Description:** Crisp search-snippet opener, scannable specs/dimensions grounded in the contact sheet & sizing charts, and the shop's `policy_footer` (when configured).
   - **Category:** Specific Etsy leaf category path (not a generic top-level bucket).
2. Call `studio_draft_save` with `{ productId, title, description, tags, category }`.
3. Inspect the returned **SEO Scorecard** (`score`, `grade`, and 8 checks: `tag_slots`, `multi_word_tags`, `title_seo`, `search_snippet_opener`, `category_depth`, `zero_ai_cliches`, `evidence_and_depth`, `buyer_clarity_footer`).
4. **Self-polish rule:** If `score < 85` OR any check fails / emits a warning, tighten the copy once and call `studio_draft_save` again to produce a higher-scoring version.

### 5. Generate Scenes (Choose Tier 1 or Tier 2)

#### Tier 1 — Agents WITH Native Image Generation (e.g., Antigravity with Nano Banana 3)
1. Call `studio_scene_prepare` with `{ productId }` to retrieve:
   - Primary product reference image path
   - Shop's `scene_design_theme` and ordered `scene_slots` blueprint
2. For each required slot, generate a clean, photorealistic, text-free Etsy listing scene using your native image generation tool (in Antigravity, built-in **Nano Banana 3**), strictly preserving the exact product geometry, color, hardware, and scale from the reference photo.
3. Call `studio_scene_import_and_scrub` with `{ productId, scenes: [{ filePath, presetKey, prompt, altText, approved }] }`.
   - Sharp strips EXIF/IPTC/XMP/C2PA metadata, logs forensics, saves under `./data/assets/`, and pushes a live SSE update directly to the open browser tab.

#### Tier 2 — Agents WITHOUT Native Image Generation (e.g., Claude Code, Cursor, Codex)
1. Call `studio_scene_save_prompt_pack` with `{ productId, mode, analysis, flowTileNumber, prompts }` containing one copy-pasteable image-to-image prompt per slot in the shop blueprint, explicitly anchored to the product reference photo and styling theme.
   - **Smart Reference Picker & Crisp Prompt Rules:**
     - Keep each slot prompt short and crisp (2–4 sentences, ~400–650 chars) so `00-all-in-one-prompt.txt` stays ~4–4.8 KB (matching `EtsyFullStack`).
     - Always record `analysis` (`productType`, `scaleAndSetting`, `rationale`), `flowTileNumber`, and distinct clean `tileNumber`s on each slot (disqualifying dimension charts, text overlays, badges, and watermarks) so up to **8 clean angles** (`00-reference-main` + `01..07-reference-angle`) are bundled automatically into both the Flow manifest and ZIP.
2. Inform the user that the **`$0` I2I Prompt Pack** is saved in Studio under **Scenes & Prompts**. They can paste each prompt into Google Flow, Gemini, or ChatGPT with their reference image attached, then drag-and-drop the results into Studio's batch dropzone for automatic Sharp EXIF/C2PA scrubbing.

#### Flow Automation (`scene.flow` Tasks)
- Run deterministic `scripts/flow-runner.mjs` **first** (0 LLM browser tokens). It uploads up to 8 clean named refs (`00-reference-main.*` + `01..07-reference-angle.*`), waits for full library upload, explicitly attaches all refs as `Ingredient image` chips in the chatbox, and pastes the clean `00-all-in-one-prompt.txt`.
- Escalate to `/browser` **only** if `flow-runner.mjs` returns `ui_drift` or `partial`.

### 6. Update Task & Report Summary
Call `studio_tasks_update` to mark the claimed task `completed` (or `failed` with `errorMessage`), then provide a concise summary with:
- Product `#NNN` and title
- Final SEO score & grade (plus whether a self-polish pass ran)
- Scenes imported & scrubbed (Tier 1) OR `$0` I2I Prompt Pack saved (Tier 2)
- Direct link to inspect in browser: `http://127.0.0.1:4321/studio/<productId>`

---

## `studio-cli` Fallback (No MCP Connected)

If your agent environment does not have MCP configured, use the bundled CLI fallback (`studio-cli` after linking, or `node packages/mcp/dist/cli.js`):

```bash
# Syntax: studio-cli <tool_name|list> [json_args] [--data-dir <path>]
#         studio-cli wait [--agent <name>] [--capabilities <a,b>] [--shop <id>] [--kind <kind>] [--timeout <sec>] [--no-claim]
node packages/mcp/dist/cli.js list

# Live Session Bridge listener (auto-wakes on browser click)
node packages/mcp/dist/cli.js wait --agent "Antigravity" --capabilities vision,image_gen

# Common workflow equivalents
node packages/mcp/dist/cli.js studio_status '{"agentName":"cli-agent"}'
node packages/mcp/dist/cli.js studio_tasks_list '{"status":"queued"}'
node packages/mcp/dist/cli.js studio_tasks_claim '{"taskId":"<taskId>"}'
node packages/mcp/dist/cli.js studio_tasks_wait '{"agentName":"cli-agent","timeoutSeconds":240}'
node packages/mcp/dist/cli.js studio_product_build_contact_sheet '{"productId":"<productId>"}'
node packages/mcp/dist/cli.js studio_draft_save '{"productId":"<productId>","title":"...","description":"...","tags":["..."],"category":"..."}'
node packages/mcp/dist/cli.js studio_scene_prepare '{"productId":"<productId>"}'
node packages/mcp/dist/cli.js studio_scene_import_and_scrub '{"productId":"<productId>","scenes":[{"filePath":"/abs/path/scene.png","presetKey":"hero","prompt":"...","approved":true}]}'
node packages/mcp/dist/cli.js studio_scene_save_prompt_pack '{"productId":"<productId>","mode":"...","prompts":[...]}'
node packages/mcp/dist/cli.js studio_tasks_update '{"taskId":"<taskId>","status":"completed"}'
```

> Run `node packages/mcp/dist/cli.js --help` for usage and all 16 tool names. Pass `--data-dir <path>` (or set `OPEN_ETSY_STUDIO_DATA_DIR`) if your data lives outside `./data`.
