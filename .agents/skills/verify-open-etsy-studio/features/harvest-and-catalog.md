# Harvest and catalog

Users add products manually on `/harvest` (or via the Chrome extension) and browse, filter, search, batch-queue, and open them from `/catalog` (`My Products`) inside the collapsible sidebar shell.

## Sub-features

- `harvest-manual` creates a manual product with photos (`REF` pinning and `Ctrl+V` paste), `Working title`, `Supplier cost (USD)`, `Source URL (optional)`, and `Specs, dimensions & agent notes` via `Scrub & Add Product`.
- `catalog-header-actions` shows the compact `Queue` pill, smart split button (`Copy + I2I ($0)` / `Copy + Flow` / `Copy + Prompts` / `Copy Only` targeting selected rows when checked or unbuilt rows when none are checked) with popover (`Choose Generate Mode` including `Copy + Google Flow (/browser)` + `Photo Pack Tools`: `Flow ZIP (N)`, `Upload Scenes`), and `+ Add Products`.
- `catalog-completeness` displays `${sceneCount}/${expectedSceneCount} scenes` on each card and a 1-click `Fill N missing` button (calling `POST /api/flow/run` with `onlyMissingSlots: true`) whenever enabled slots are still missing.
- `catalog-trash-confirm` opens a `ConfirmDialog` (`Move to Trash`) before both single-card Trash and bulk `Trash (N)` actions.
- `sidebar-brand-lockup` renders the `BrandLogo` (expanded) / `BrandMark` (collapsed) header above the active shop switcher.
- `catalog-filter` filters products by status (`All (N)`, `Draft (N)`, `Approved (N)`, `Listed (N)`, `Needs Flow (N)`, `Trash (N)`) and search query.
- `catalog-bulk-bar` shows a single-row light sticky bar (`N selected`, `× Clear`, `Export (.zip)`, optional `Copy to Shop…`, `Mark Listed`, `Mark Unlisted`, `Trash (N)` or Trash actions) with an upward `•••` menu (`Approve Drafts`, `Copy Agent Prompt`, optional `Save to Disk`, `Reset Built`).
- `sidebar-edge-toggle` floats the `Collapse sidebar` / `Expand sidebar` button on the sidebar's right border edge and keeps setup tabs tucked under `Show Setup Tabs`.
- `catalog-open-studio` opens a product directly in `/studio/:productId`.

## How to get to it (user POV)

- Click `1. Add Products` (`/harvest`) or `2. My Products` (`/catalog`) in the left sidebar.
- Navigate directly to `<url>/harvest` or `<url>/catalog`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Create product and exercise new catalog controls.** Seed via `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` (or fill and submit `/harvest` directly), then run `browser-run`:
  ```json
  [
    { "action": "goto", "path": "/catalog" },
    { "action": "waitText", "text": "Verify Ceramic Lamp" },
    { "action": "snapshot", "file": "catalog-with-product.json" },
    { "action": "clickButton", "name": "Select all" },
    { "action": "assertVisible", "name": "Export (.zip)" },
    { "action": "screenshot", "file": "catalog-selected.png" },
    { "action": "clickButton", "name": "Clear" },
    { "action": "clickButton", "name": "Collapse sidebar" },
    { "action": "screenshot", "file": "catalog-sidebar-collapsed.png" },
    { "action": "clickButton", "name": "Expand sidebar" },
    { "action": "clickButton", "name": "Approved (" },
    { "action": "clickButton", "name": "All (" }
  ]
  ```
- **Verify SQLite persistence.** Run `verify-studio.mjs db-check` and confirm `"Verify Ceramic Lamp"` exists in `products`.

## Gotchas

- Filter pills include live counts (`All (N)`, `Draft (N)`, `Approved (N)`, `Listed (N)`, `Needs Flow (N)`, `Trash (N)`); match prefixes rather than old names like `Published` or `Trashed`.
- `Reset Built` is no longer in the top `Select all` strip—it lives inside the bulk bar's `•••` overflow menu.
- AliExpress URL bulk harvesting depends on the Chrome extension and external network pages—do not expect headless Chrome runs to scrape AliExpress.
- `Flow ZIP (N)` inside the header popover stays disabled with a `Select rows` hint when zero products are checked.
- `Needs Flow (N)` is computed client-side over the currently fetched filter set, so switching to narrower filters updates that count.
