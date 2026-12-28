# Shop rules

Shop Rules (`/shop-profiles`) lets users configure brand voice, SEO/formatting rules, policy footer, pricing markup, and 1–10 scene slots with a single floating `Save Shop Rules` bar at the bottom of the viewport.

## Sub-features

- `rules-defaults` pre-fills blank fields with universal default shop rules without overwriting user-configured fields.
- `rules-reset` restores universal defaults when clicking `Reset to Defaults`.
- `rules-slots` supports enabling, renaming, reordering, and switching Auto/Custom direction on 1–10 scene slots.
- `rules-save-sticky` keeps the `Save Shop Rules` bar floating/visible while scrolling and persists edits to SQLite.

## How to get to it (user POV)

- Click `Shop Setup` → `Shop Rules` in the left sidebar.
- Navigate directly to `http://127.0.0.1:<port>/shop-profiles`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed (via `Skip setup`).
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Verify sticky save bar and save.** Save this JSON to a temp `steps.json` and run `node .agents/skills/verify-open-etsy-studio/scripts/verify-studio.mjs browser-run --steps-file <steps.json>`:
  ```json
  [
    { "action": "goto", "path": "/shop-profiles" },
    { "action": "waitText", "text": "Shop Rules & Blueprints" },
    { "action": "assertVisible", "name": "Save Shop Rules" },
    { "action": "screenshot", "file": "shop-rules-top.png" },
    { "action": "scroll", "y": 900 },
    { "action": "assertVisible", "name": "Save Shop Rules" },
    { "action": "screenshot", "file": "shop-rules-scrolled.png" }
  ]
  ```
- **Confirm persistence after editing.** Add a `fillLabel` step + `clickButton "Save Shop Rules"` + reload, then run `verify-studio.mjs db-check` to verify the updated shop record is stored in `studio.db`.

## Gotchas

- `Reset to Defaults` only updates browser form state until you click `Save Shop Rules`—do not assert DB changes before saving.
- The `Shop Setup` sidebar section starts collapsed by default unless navigated directly or expanded.
- Never overwrite existing user-configured fields when testing defaults logic; test blank-field hydration on a fresh isolated shop.
