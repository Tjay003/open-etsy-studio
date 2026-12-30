# Agent queue and Google Flow

The `AgentQueueDrawer` slide-over and `TaskFlowInspector` modal let users monitor queued/working tasks, connect Google Flow with one click, cancel running or queued tasks, retry failed ones, and inspect the 8-node workflow diagram with real saved `stage_log_json` events and clickable Google Flow project links.

## Sub-features

- `queue-flow-status` displays the Google Flow status bar (`GET /api/flow/status`) with ready/not-signed-in pill and 1-click `Connect Google Flow` / `Reconnect Flow` button (`POST /api/flow/login`).
- `queue-task-actions` renders per-task `Inspect flow`, `Cancel` (on `queued`/`processing` tasks via `POST /api/tasks/:taskId/cancel`), and `Retry` (on `failed`/`cancelled` tasks), plus `Cancel all queued (N)` and `Clear history (N)`.
- `flow-inspector-modal` opens `TaskFlowInspector` (`z-50`), mapping real `stage_log_json` events to the 8 pipeline nodes (with percentage fallback only when logs are empty), showing `flow-runner.mjs (0 tokens)` on `Scene Gen` for `scene.flow` tasks, a scrollable `Live Stage Log (N)` footer, and conditional `Open Flow Project` links when `projectUrl` is recorded.
- `queue-escape-layering` ensures pressing `Escape` closes `TaskFlowInspector` or `ConfirmDialog` first without closing `AgentQueueDrawer` underneath.

## How to get to it (user POV)

- Click `Queue` in the left sidebar footer (or the header `Queue` pill on `/catalog`).
- Click `Inspect flow` on any task card inside the drawer.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch`, setup completed, and at least one product seeded (`seed-product`).
- Seed sample tasks using `verify-studio.mjs seed-task --status completed` and `verify-studio.mjs seed-task --status processing --progress 62 --message "Capturing 3/5 Flow scenes..."`.

- **Exercise queue bar, Inspect Flow modal, Escape layering, and per-task Cancel.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/catalog" },
    { "action": "waitText", "text": "My Products" },
    { "action": "clickButton", "name": "Queue", "exact": true },
    { "action": "waitText", "text": "Agent Queue" },
    { "action": "assertVisible", "name": "Connect Google Flow" },
    { "action": "assertVisible", "name": "Cancel" },
    { "action": "clickButton", "name": "Inspect flow" },
    { "action": "waitText", "text": "Open Flow Project" },
    { "action": "screenshot", "file": "inspect-flow.png" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "assertVisible", "name": "Close agent queue" },
    { "action": "clickButton", "name": "Cancel" },
    { "action": "pressKey", "key": "Escape" }
  ]
  ```
- **Verify SQLite side effect.** Run `verify-studio.mjs db-check` and confirm the cancelled task is recorded under `agentTasks`.

## Gotchas

- **Do NOT click `Connect Google Flow` / `Reconnect Flow`** during headless verification: `POST /api/flow/login` launches a visible Chrome/Brave/Edge sign-in window against `<dataDir>/flow-chrome-profile`.
- **Do NOT call `POST /api/flow/run`** during automated UI tests: it spawns Playwright against external `https://flow.google.com/`.
- `Open Flow Project` links only appear when a task's `stage_log_json` metrics or `result_json` contain a `projectUrl`.
- `Live Stage Log (N)` renders uppercase via CSS (`LIVE STAGE LOG (N)`), so `waitText` should match case-sensitive visible text like `Open Flow Project` or `Stage Notes`.
