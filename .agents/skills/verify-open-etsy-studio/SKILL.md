---
name: verify-open-etsy-studio
description: "Verify Open Etsy Studio's local web UI (packages/web) and Hono/SQLite backend (packages/server, packages/core) end-to-end on an isolated port and disposable data directory. Reach for this skill after UI/UX, layout, sticky-bar, form, routing, or backend/SQLite changes that need visual screenshot proof, console checks, and DB persistence checks."
---

# Verify Open Etsy Studio

Use this skill to drive the real Open Etsy Studio app like a user—without touching the user's real `./data/` directory or live server on `http://127.0.0.1:4321`.

Read [`features/README.md`](./features/README.md) before driving a feature, then follow the matching feature file.

## Launch

Ensure workspace packages are built first (skip if `packages/server/dist/cli.js` and `packages/web/dist/index.html` are already up to date with your changes):

```powershell
pnpm build
```

Launch an isolated instance on port `4399` with a disposable `--data-dir` in the OS temp folder:

```powershell
node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs launch
```

- Pass `--port <num>` if `4399` is busy, or `--run-id <id>` to name the run.
- **Ready condition:** `launch` polls `GET http://127.0.0.1:<port>/api/status` until HTTP `200`, `ok: true`, SQLite schema stats respond (`setupCompleted` boolean + `shops` array), and `dataDir` matches the isolated temp directory.
- **Single-shell rule (Windows):** Some agent shell runners reap detached child processes when a command returns. Run `launch`, `doctor`, `browser-run`, `db-check`, and `cleanup` inside a single PowerShell `try { ... } finally { cleanup }` command so the isolated server stays alive for the whole journey and is guaranteed to tear down.
- Output prints JSON with `{ runId, pid, url, port, dataDir, evidenceDir, logFile, startedAt }`. Save `url` and `evidenceDir` for the rest of the run.
- **Isolation:** The user's real `./data/` and `:4321` server are never touched. Do **not** drive two verification runs simultaneously (they share the temp state file `open-etsy-studio-verify-state.json`).

## Doctor

Run this read-only health check whenever starting a run or when anything looks off:

```powershell
node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs doctor
```

It checks that:
- the spawned PID is still alive,
- `packages/web/dist/index.html` exists,
- `GET <url>/api/status` returns `200`,
- the server's reported `dataDir` matches the isolated temp dir and is NOT `<repoRoot>/data`.

Exit code `0` with `"ok": true` means the instance is safe to drive.

## Drive

Primary browser harness: **`verify-studio.mjs browser-run`** (zero-dependency headless Chrome/Edge CDP runner using Node 22+ built-in `WebSocket` and `fetch`). It launches a disposable Chrome profile, executes a JSON array of user actions, records `console.error` and uncaught exceptions, writes snapshots/screenshots into `evidenceDir`, and tears down only the spawned browser PID.

Supported `browser-run` step actions (passed via `--steps-file <path>` or `--steps '<json>'`):
- `goto`: `{ "action": "goto", "path": "/" }`
- `waitText`: `{ "action": "waitText", "text": "My Products" }`
- `assertPath`: `{ "action": "assertPath", "path": "/catalog" }`
- `clickButton`: `{ "action": "clickButton", "name": "Scenes", "exact": true }` (prefers the topmost open `dialog[open]`/`[role="dialog"]` before falling back to the full document, and prefers exact button text/label match before substring match; set `"exact": true` to disallow substring fallback)
- `fillLabel`: `{ "action": "fillLabel", "label": "Title", "value": "Verify Ceramic Lamp" }`
- `pressKey`: `{ "action": "pressKey", "key": "Escape" }`
- `scroll`: `{ "action": "scroll", "y": 800 }`
- `assertVisible`: `{ "action": "assertVisible", "name": "Save Shop Rules" }`
- `snapshot`: `{ "action": "snapshot", "file": "before.json" }`
- `screenshot`: `{ "action": "screenshot", "file": "before.png", "fullPage": false }`

Prefer accessible names, headings, and labels over DOM positions or brittle CSS selectors:
- Setup Wizard: `Skip setup`, `Skip for now`, `Choose Your Working Folder`
- Sidebar nav: `1. Add Products`, `2. My Products`, `3. Listing Notebook`, `4. Export & Sheets`, `Photo Cleaner`, `Shop Rules`, `Agent & Storage`
- Shop Rules: `Reset to Defaults`, `Save Shop Rules`
- Studio: `Save Draft`, `Approve`, `Pack (.zip)`
- **Critical safety gotcha:** Do **not** click `Save Folder & Next` on `/setup` Step 1 or edit storage folders on `/agent` during routine verification. `POST /api/storage/config` writes to the user's global `~/.open-etsy-studio/config.json`. Always use `Skip setup` or `Skip for now` to bypass the wizard on an isolated run.
- **Native OS dialogs & Chrome extension UI:** Headless Chrome cannot click Windows `FolderBrowserDialog` popups or Chrome extension popup/sidepanel UIs. Report those paths as unverified by browser automation and verify the backing HTTP endpoints or `pnpm extension:check` instead.

## Evidence

Store all proof artifacts inside the `evidenceDir` printed by `launch` (under `%TEMP%\open-etsy-studio-verify-evidence\<runId>\`). Never write screenshots or dumps into the repo root or `./data/`.

Proof standards:
1. **Before + action + after:** Capture both the initial screen and the resulting state after the user action (snapshot JSON and PNG screenshot).
2. **Zero console errors:** `browser-run` fails automatically (exit code `1`) if `consoleErrors` or `exceptions` are non-empty.
3. **Side-effect check:** For any mutation (setup skip, shop rules save, product creation, draft approval), run `db-check` to confirm the change persisted in the isolated `studio.db` SQLite database.
4. **Honest reporting:** If a path could not be driven or lacked a precondition, report it explicitly rather than claiming another path covered it.

## Cleanup

Always tear down the verification run when finished (including after a failed iteration):

```powershell
node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs cleanup
```

- `browser-run` automatically kills its spawned Chrome PID and deletes its temporary Chrome profile when it finishes.
- `cleanup` kills **only** the server PID recorded in `open-etsy-studio-verify-state.json` (never by process name like `node.exe`), deletes the disposable `dataDir`, and removes the state JSON.
- It **never** deletes `evidenceDir`—proof screenshots, snapshots, and `server.log` survive cleanup. Confirm `evidenceExists: true` in the JSON output.

## Helpers

All helper subcommands live in `.agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs` (Node 22+ built-ins only, zero extra dependencies):

| Subcommand | Example | Purpose |
| --- | --- | --- |
| `launch` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs launch --port 4399` | Start isolated server on empty temp `--data-dir` and wait for `/api/status` ready. |
| `doctor` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs doctor` | Read-only check verifying PID, build dist, `/api/status`, and isolation. |
| `seed-product` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` | Create a manual test product via `POST /api/products` on the isolated instance. |
| `seed-task` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs seed-task --status completed` | Insert a sample `agent_tasks` row with canonical `flow.*` stage logs and timing metrics (`--rate-limited`, `--error-message <text>` supported) into the isolated `studio.db` for Queue/Inspector tests. |
| `browser-run` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs browser-run --steps-file steps.json` | Drive headless Chrome via CDP, check console/exceptions, save snapshots & PNGs to `evidenceDir`. |
| `db-check` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs db-check` | Open isolated `studio.db` read-only and print summary of settings, shops, products, drafts, and tasks. |
| `cleanup` | `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs cleanup` | Terminate only the spawned PID, delete disposable `dataDir`, preserve `evidenceDir`. |
