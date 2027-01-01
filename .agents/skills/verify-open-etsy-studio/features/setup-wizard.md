# Setup wizard

First-run users are redirected to the 6-step Setup Wizard at `/setup`, where they can either walk through configuration or click `Skip setup` / `Skip for now` to enter the app immediately with universal defaults.

## Sub-features

- `setup-redirect` automatically redirects `/` to `/setup` when `setupCompleted` is `false`.
- `setup-skip-header` lets the user click `Skip setup` in the header to complete setup immediately with defaults and navigate to `/catalog`.
- `setup-skip-footer` offers `Skip for now` in the wizard footer on steps 1–5.
- `setup-persists` marks `setup_completed = "true"` in SQLite so subsequent visits to `/` land on `/catalog`.
- Step 5 (`Connect Agent`) also displays live Built-in Auto-Worker status (`GET /api/worker/status`).

## How to get to it (user POV)

- Open `http://127.0.0.1:<port>/` on a fresh data directory; the app redirects to `/setup`.
- Navigate directly to `http://127.0.0.1:<port>/setup`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` with a brand-new empty temp `dataDir` (`setupCompleted: false`).
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Run setup-skip journey.** Save this JSON to a temp `steps.json` and run `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs browser-run --steps-file <steps.json>`:
  ```json
  [
    { "action": "goto", "path": "/" },
    { "action": "assertPath", "path": "/setup" },
    { "action": "waitText", "text": "Choose Your Working Folder" },
    { "action": "snapshot", "file": "setup-wizard-before.json" },
    { "action": "screenshot", "file": "setup-wizard-before.png" },
    { "action": "clickButton", "name": "Shop Identity" },
    { "action": "waitText", "text": "Shop Identity & Brand Voice" },
    { "action": "clickButton", "name": "Skip setup" },
    { "action": "assertPath", "path": "/catalog" },
    { "action": "waitText", "text": "My Products" },
    { "action": "goto", "path": "/" },
    { "action": "assertPath", "path": "/catalog" },
    { "action": "snapshot", "file": "setup-wizard-after.json" },
    { "action": "screenshot", "file": "setup-wizard-after.png" }
  ]
  ```
  Expect `"ok": true`, `"consoleErrors": []`, and `"exceptions": []`.
- **Inspect proof visually.** Open `setup-wizard-before.png` and `setup-wizard-after.png` inside `evidenceDir` to confirm clean rendering.
- **Verify SQLite side effect.** Run `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs db-check`. Confirm `"setup_completed": true`.

## Gotchas

- **Do NOT click `Save Folder & Next →` on Step 1** (or `Open Existing Studio →` when switching folders) during routine verification: `POST /api/storage/config` persists to the user's global `~/.open-etsy-studio/config.json`, which would leak a temp folder into the user's real app config.
- Native Windows `FolderBrowserDialog` triggered by `Browse…` cannot be driven by headless Chrome; leave it out of automated runs and report it as unverified if changed.
- Re-visiting `/` after `Skip setup` goes straight to `/catalog` instead of `/setup`.
- Clicking `Skip setup` saves the current shop fields (falling back to `DEFAULT_SHOP_RULES` / `"My Etsy Shop"`) and then calls `completeSetup`.
