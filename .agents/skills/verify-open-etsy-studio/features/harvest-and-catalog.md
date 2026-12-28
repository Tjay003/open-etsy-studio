# Harvest and catalog

Users add products manually on `/harvest` (or via the Chrome extension) and browse, filter, search, and open them from `/catalog`.

## Sub-features

- `harvest-manual` creates a manual product with title, quote price, and notes.
- `catalog-list` displays created products with item numbers and status counts.
- `catalog-filter` filters products by status (`All`, `Draft`, `Approved`, `Published`, `Trashed`) and search query.
- `catalog-open-studio` opens a product directly in `/studio/:productId`.

## How to get to it (user POV)

- Click `1. Add Products` (`/harvest`) or `2. My Products` (`/catalog`) in the left sidebar.
- Navigate directly to `<url>/harvest` or `<url>/catalog`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Create product and confirm in catalog.** Seed via `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` (or fill and submit `/harvest` directly), then run `browser-run`:
  ```json
  [
    { "action": "goto", "path": "/catalog" },
    { "action": "waitText", "text": "Verify Ceramic Lamp" },
    { "action": "snapshot", "file": "catalog-with-product.json" },
    { "action": "screenshot", "file": "catalog-with-product.png" },
    { "action": "clickButton", "name": "Approved" },
    { "action": "screenshot", "file": "catalog-filter-approved.png" },
    { "action": "clickButton", "name": "All" }
  ]
  ```
- **Verify SQLite persistence.** Run `verify-studio.mjs db-check` and confirm `"Verify Ceramic Lamp"` exists in `products`.

## Gotchas

- AliExpress URL bulk harvesting depends on the Chrome extension and external network pages—do not expect headless Chrome runs to scrape AliExpress.
- When testing downstream pages without exercising `/harvest`, seed quickly with `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"`.
