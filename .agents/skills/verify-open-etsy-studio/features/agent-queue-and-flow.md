# Agent queue and Google Flow

The `AgentQueueDrawer` slide-over and `TaskFlowInspector` modal let users monitor queued/working/rate-limited tasks, choose a Google Flow browser, connect Google Flow with one click, dismiss rate-limit alerts, cancel running or queued tasks, retry failed ones, and inspect the 8-node workflow diagram with real saved `stage_log_json` events, timing pills, and clickable Google Flow project links.

## Sub-features

- `queue-flow-status` displays the Google Flow status bar (`GET /api/flow/status`) with browser selector (`auto`/`brave`/`chrome`/`edge` via `POST /api/flow/browser`), ready / not-signed-in / `Flow Rate-Limited` chip, 1-click `Connect Google Flow` / `Reconnect Flow` button (`POST /api/flow/login`), and a dismissible `role="alert"` rate-limit banner (`POST /api/flow/clear-limit`). In `App.tsx`, SSE `flow.status` events with `payload.rateLimited === true` also show a deduplicated toast (`"Google Flow rate limit reached — Flow stopped"`) with an `Open Queue` action.
- `queue-task-actions` renders per-task `Inspect flow`, `Cancel` (on `queued`/`processing` tasks via `POST /api/tasks/:taskId/cancel`), `Retry` (on `failed`/`cancelled` tasks), and a `Rate Limited` amber badge on rate-limited failed tasks, plus `Cancel all queued (N)` and `Clear history (N)`.
- `flow-inspector-modal` opens `TaskFlowInspector` (`z-50`), mapping `stage_log_json` events to the 8 pipeline nodes (with `Math.max(eventIdx, pctIdx)` and per-node percentage fallback when a node has no logged events), showing `Open Studio` header link, `flow-runner.mjs (0 tokens)` on `Scene Gen` for `scene.flow` tasks, `timingPills` (`Sheet`, `AI`, `Flow Warmup`, `Flow`), `Stopped · Rate Limit` status badge, `$0 I2I Prompt Pack Fallback` branch, a scrollable `Live Stage Log (N)` footer, and conditional `Open Flow Project` links when `projectUrl` is recorded.
- `queue-escape-layering` ensures pressing `Escape` closes `TaskFlowInspector` or `ConfirmDialog` first without closing `AgentQueueDrawer` underneath.

## How to get to it (user POV)

- Click `Queue` in the left sidebar footer (or the header `Queue` pill on `/catalog`).
- Click `Inspect flow` on any task card inside the drawer.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch`, setup completed, and at least one product seeded (`seed-product`).
- Seed sample tasks in **reverse visual order** (`listTasks` sorts `ORDER BY created_at DESC`), so `completed` renders first at the top:
  1. `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs seed-task --status failed --rate-limited`
  2. `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs seed-task --status processing --progress 62 --message "Capturing 3/5 Flow scenes..."`
  3. `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs seed-task --status completed`

- **Exercise queue bar, Rate Limited badge, Inspect Flow modal, Escape layering, and per-task Cancel.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/catalog" },
    { "action": "waitText", "text": "My Products" },
    { "action": "clickButton", "name": "Queue", "exact": true },
    { "action": "waitText", "text": "Agent Queue" },
    { "action": "waitText", "text": "Rate Limited" },
    { "action": "assertVisible", "name": "Connect Google Flow" },
    { "action": "assertVisible", "name": "Cancel" },
    { "action": "clickButton", "name": "Inspect flow" },
    { "action": "waitText", "text": "Open Flow Project" },
    { "action": "waitText", "text": "Flow Warmup" },
    { "action": "screenshot", "file": "inspect-flow.png" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "assertVisible", "name": "Close agent queue" },
    { "action": "clickButton", "name": "Cancel" },
    { "action": "waitText", "text": "Cancelled by user." },
    { "action": "pressKey", "key": "Escape" }
  ]
  ```
- **Verify SQLite side effect.** Run `verify-studio.mjs db-check` and confirm `agentTasks` reports `{ "completed": 1, "cancelled": 1, "failed": 1 }`.

## Gotchas

- **Seed order matters:** `listTasks` sorts `ORDER BY created_at DESC`, and `clickButton` matches the first visible button in DOM order. Always seed `completed` **last** so `Inspect flow` opens the task containing `projectUrl` and timing metrics.
- **Do NOT click `Connect Google Flow` / `Reconnect Flow`** during headless verification: `POST /api/flow/login` launches a visible Chrome/Brave/Edge sign-in window against `<dataDir>/flow-brave-profile`, `<dataDir>/flow-edge-profile`, or `<dataDir>/flow-chrome-profile`.
- **Do NOT call `POST /api/flow/run`** during automated UI tests: it spawns Playwright against external `https://flow.google.com/`.
- `Open Flow Project` links only appear when a task's `stage_log_json` metrics or `result_json` contain a `projectUrl`.
- `Live Stage Log (N)` renders uppercase via CSS (`LIVE STAGE LOG (N)`), so `waitText` should match case-sensitive visible text like `Open Flow Project` or `Flow Warmup`.
