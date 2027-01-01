# Shop rules

Shop Rules (`/shop-profiles`) lets users manage multiple Etsy shops and configure brand voice, SEO/formatting rules, description structure, banned language, scene design theme, policy footer, pricing markup, next item number, and 1–10 scene slots with a single floating `Save Shop Rules` bar at the bottom of the viewport.

## Sub-features

- `rules-defaults` pre-fills blank fields with universal default shop rules (`DEFAULT_SHOP_RULES`) without overwriting user-configured fields, and displays the `Google Sheets webhook` status row (`Manage webhook on Export & Sheets →`) below `Policy footer` inside the Shop Identity & Rules card.
- `rules-reset` opens a confirmation dialog when clicking `Reset to Defaults`; confirming resets only the 6 universal rule fields (`voice`, `seo_rules`, `banned_language`, `description_structure`, `formatting_rules`, `scene_design_theme`) while leaving shop identity, policy footer, pricing, and scene slots untouched.
- `rules-slots` supports enabling, renaming, reordering, switching Auto/Custom direction, `Default (4)` / `Etsy Full (6)` presets, Flow ZIP template uploads (`POST /api/shops/:shopId/slot-template`), copying slots locally from sibling shops (requires clicking `Save Shop Rules` to persist via `PATCH /api/shops/:shopId`), and global/per-slot inspo theme analysis (`POST /api/shops/:shopId/analyze-theme`) across 1–10 scene slots.
- `rules-pricing` configures automated markup multiplier and rounding with a live `$18.50 quote → …` preview.
- `rules-advanced` provides collapsible `Advanced Prompt & Numbering` and `Enforced Etsy & Evidence Rules` sections.
- `rules-save-sticky` displays an `Unsaved changes` / `Saved` chip alongside `Reset to Defaults` and `Save Shop Rules`, stays floating while scrolling, and persists edits to SQLite.

## How to get to it (user POV)

- Click `Show Setup Tabs` → `Shop Rules` in the left sidebar.
- Navigate directly to `http://127.0.0.1:<port>/shop-profiles`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed (via `Skip setup`).
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Verify sticky save bar, reset confirmation, and SQLite persistence.** Run `verify-studio.mjs browser-run --steps-file <steps.json>`:
  ```json
  [
    { "action": "goto", "path": "/shop-profiles" },
    { "action": "waitText", "text": "Shop Rules & Blueprints" },
    { "action": "assertVisible", "name": "Save Shop Rules" },
    { "action": "screenshot", "file": "shop-rules-top.png" },
    { "action": "scroll", "y": 900 },
    { "action": "assertVisible", "name": "Save Shop Rules" },
    { "action": "screenshot", "file": "shop-rules-scrolled.png" },
    { "action": "clickButton", "name": "Reset to Defaults", "exact": true },
    { "action": "waitText", "text": "Reset universal rules to defaults?" },
    { "action": "clickButton", "name": "Reset to Defaults", "exact": true },
    { "action": "fillLabel", "label": "Shop name", "value": "Verified Ceramic Shop" },
    { "action": "clickButton", "name": "Etsy Full (6)", "exact": true },
    { "action": "clickButton", "name": "Save Shop Rules", "exact": true },
    { "action": "waitText", "text": "Shop rules saved" },
    { "action": "goto", "path": "/shop-profiles" },
    { "action": "waitText", "text": "Verified Ceramic Shop" },
    { "action": "screenshot", "file": "shop-rules-saved.png" }
  ]
  ```
- **Confirm persistence.** Run `verify-studio.mjs db-check` and confirm `shops[0].shop_name === "Verified Ceramic Shop"` and `shops[0].sceneSlotsCount === 6`.

## Gotchas

- Clicking `Reset to Defaults` first opens a `ConfirmDialog`—you must confirm inside the modal, and it still only updates browser form state until you click `Save Shop Rules`.
- `hasUnsavedChanges` can appear immediately on a newly loaded shop if blank DB rule fields were hydrated with `DEFAULT_SHOP_RULES`.
- Background SSE status refreshes key form resets on `activeShop?.id` so they do not wipe active unsaved typing.
- Clicking `Copy from shop…` clones slots in browser form state (`cloneSceneSlots`); it does not call `POST /api/shops/:shopId/copy-slots` directly, so you must click `Save Shop Rules` to persist.
