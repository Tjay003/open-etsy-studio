# Studio notebook

The Listing Notebook (`/studio/:productId`) is a two-pane workbench combining a Hero Stage / Gallery Order strip (plus EXIF/C2PA scrubber dropzone) on the left and a 4-tab inspector (`Copy`, `Scenes`, `Supplier`, `Details`) on the right, with a floating `Save Draft` / `Approve` / `Pack (.zip)` bar on the `Copy` tab.

## Sub-features

- `studio-open` loads a specific product's workspace via `/studio/:productId` with `requestIdRef` stale-response protection on rapid switching.
- `studio-floating-bar` keeps `Save Draft`, `Approve`, `Pack (.zip)` (and conditional `Disk` when `exportDir` is set) visible as a sticky bottom bar on `activeTab === "copy"`.
- `studio-save-approve` persists draft edits and marks the draft approved in SQLite while protecting unsaved edits from silent background SSE refreshes.
- `studio-scenes-tab` switches to `Scenes` (`Queue Scenes`, `Copy + Flow`, `Run Flow Direct` / `Fill N Missing`, `Prompts ($0)`, `Brief`, `Download Flow ZIP`, conditional `Clean Scenes (.zip)`, `Flow Agent Brief` / `Separate Slots` toggle, dropzone, prompt pack save) without console errors.
- `studio-supplier-details` exposes `Supplier` (`REF`/`SIZING` pins) and `Details` (`Build Sheet`, `Copy to Shop`, `Reset Built`) tabs.
- `studio-drawers-focus` opens `ListingRailDrawer` (`Listings`, `z-50`, `backdrop-blur-sm`), `Expand Focus` modal (`z-40`, `backdrop-blur-md`), and `AgentQueueDrawer` (`z-40`, `backdrop-blur-sm`), all closing on `Escape`.

## How to get to it (user POV)

- Click a product card from `2. My Products` (`/catalog`).
- Click `3. Listing Notebook` in the sidebar, or navigate directly to `<url>/studio/<productId>`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- At least one product exists (seed via `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` if needed).

- **Open product, check floating bar, drawers, Escape, and Scenes tab.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/studio/<productId>" },
    { "action": "waitText", "text": "Verify Ceramic Lamp" },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "scroll", "y": 800 },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "clickButton", "name": "Listings" },
    { "action": "assertVisible", "name": "Close listings drawer" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "clickButton", "name": "Expand Focus" },
    { "action": "assertVisible", "name": "Close Focus" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "clickButton", "name": "Scenes" },
    { "action": "waitText", "text": "Scenes" },
    { "action": "screenshot", "file": "studio-scenes.png" },
    { "action": "clickButton", "name": "Copy" },
    { "action": "screenshot", "file": "studio-notebook.png" },
    { "action": "snapshot", "file": "studio-notebook.json" }
  ]
  ```
- **Verify DB state.** Run `verify-studio.mjs db-check` after any draft save/approval to confirm `listing_drafts` reflects the change.

## Gotchas

- The sticky floating bar only renders on the `Copy` tab; switching to `Scenes`, `Supplier`, or `Details` hides it.
- The `Disk` export button only renders when `exportDir` is configured.
- `ListingRailDrawer` uses `z-50`, while `AgentQueueDrawer` and the `Expand Focus` modal use `z-40`. `AgentQueueDrawer` yields `Escape` whenever either its `ConfirmDialog` (`confirmMode !== null`) or `TaskFlowInspector` (`inspectedTaskId !== null`) is open.
- `Fill N Missing` replaces `Run Flow Direct` only when `missingSceneCount > 0 && sceneVariants.length > 0`.
- Freshly seeded products without a draft or generated scenes show empty/placeholder states until a draft is saved or a live agent processes the task.
