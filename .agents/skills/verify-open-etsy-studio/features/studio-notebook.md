# Studio notebook

The Listing Notebook (`/studio/:productId`) lets users review product photos, edit SEO copy and tags, inspect the Etsy/Google/Pinterest scorecard, and manage generated scenes and prompt packs with a floating `Save Draft` / `Approve` / `Pack (.zip)` action bar.

## Sub-features

- `studio-open` loads a specific product's workspace via `/studio/:productId`.
- `studio-floating-bar` keeps `Save Draft`, `Approve`, and `Pack (.zip)` visible as a sticky bottom bar while scrolling copy.
- `studio-save-approve` persists draft edits and marks the draft approved in SQLite.
- `studio-scenes-tab` switches to the scenes/prompts view without console errors.

## How to get to it (user POV)

- Click a product card from `2. My Products` (`/catalog`).
- Click `3. Listing Notebook` in the sidebar, or navigate directly to `<url>/studio/<productId>`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- At least one product exists (seed via `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` if needed).

- **Open product and capture floating bar.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/studio/<productId>" },
    { "action": "waitText", "text": "Verify Ceramic Lamp" },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "screenshot", "file": "studio-notebook.png" },
    { "action": "scroll", "y": 800 },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "snapshot", "file": "studio-notebook.json" }
  ]
  ```
- **Verify DB state.** Run `verify-studio.mjs db-check` after any draft save/approval to confirm `listing_drafts` reflects the change.

## Gotchas

- Freshly seeded products without a draft or generated scenes show empty/placeholder states for the draft editor and scenes gallery—this is expected until a draft is saved or a live agent processes the task.
- Saving a draft and approving it are separate state transitions; verify `review_status` in `db-check` if testing approval.
