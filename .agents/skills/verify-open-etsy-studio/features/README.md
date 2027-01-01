# Open Etsy Studio verification map

This directory is the maintained source for verifying user-facing behavior in Open Etsy Studio. Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Build the workspace (`pnpm build`) if `packages/server/dist` or `packages/web/dist` is stale.
- Launch an isolated server via `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs launch`.
- Run `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs doctor` and require `"ok": true`.
- Never drive the user's live server at `http://127.0.0.1:4321` or touch `./data/`.
- Do not modify global storage config (`POST /api/storage/config`) during verification runs.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise.
- Drive the UI with `verify-studio.mjs browser-run --steps-file <path>` (headless Chrome CDP).
- Prefer accessible roles, headings, and button/label names over CSS selectors or DOM positions.
- Use `verify-studio.mjs seed-product` only to establish catalog preconditions when testing downstream pages (`/catalog`, `/studio`, `/sheets`); when testing product creation itself, drive `/harvest` in the browser.
- Always run `verify-studio.mjs cleanup` after the run—even on failure. Never delete `evidenceDir`.

## Proof and skip reporting

- Capture the user action and the resulting state (before + after screenshots and snapshots).
- Save all proof artifacts under the `evidenceDir` returned by `launch`.
- `browser-run` fails automatically on any `console.error` or uncaught page exception.
- For mutations, run `verify-studio.mjs db-check` to confirm SQLite persistence in the isolated database.
- Report any skipped or unreachable path (such as Windows native folder pickers or Chrome extension UI) with the attempted command and reason. Never claim it was verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with verify-studio.mjs` (starting with `Preconditions:`)
4. `Gotchas`

## Features

- [Setup wizard](./setup-wizard.md) covers first-run redirect, `Skip setup` / `Skip for now`, default rule hydration, and redirect to `/catalog`.
- [Shop rules](./shop-rules.md) covers universal defaults, `Reset to Defaults`, scene slots, pricing preview, sticky `Save Shop Rules` bar, and SQLite persistence.
- [Harvest and catalog](./harvest-and-catalog.md) covers manual product creation on `/harvest` and filtering/opening products on `/catalog`.
- [Studio notebook](./studio-notebook.md) covers the Copy & SEO tab, sticky `Save Draft` / `Approve` / `Pack (.zip)` bar, SEO scorecard, and Scenes & Prompts tab.
- [Photo cleaner and export](./photo-cleaner-and-export.md) covers `/scrubber` metadata cleaning and `/sheets` approved queue & export controls.
- [Agent and storage](./agent-and-storage.md) covers `/agent` live agent heartbeat, Universal Multi-Provider Auto-Worker controls, Google Flow status bar/browser picker/rate-limit banner, PC storage/export folder status, Live Session Bridge & MCP snippets, `studio-cli` examples, and Chrome extension instructions.
- [Agent queue and Google Flow](./agent-queue-and-flow.md) covers `AgentQueueDrawer`, Flow browser picker/login/rate-limit banner, SSE rate-limit toast, per-task `Cancel`/`Retry`, `TaskFlowInspector` 8-node diagram with timing pills, `Live Stage Log`, and `Escape` layering.
