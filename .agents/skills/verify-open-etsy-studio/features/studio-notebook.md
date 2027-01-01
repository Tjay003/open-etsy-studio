# Studio notebook

The Listing Notebook (`/studio/:productId`) is a two-pane workbench combining a Hero Stage / Gallery Order strip on the left (showing the EXIF/C2PA scrubber dropzone only when no clean scenes exist yet) and a 4-tab inspector (`Copy`, `Scenes`, `Supplier`, `Details`) on the right, with a `Posted on Etsy` header toggle, live `Etsy / Google / Pinterest SEO Scorecard`, and a floating `Save Draft` / `Approve` / `Pack (.zip)` bar on the `Copy` tab.

## Sub-features

- `studio-open` loads a specific product's workspace via `/studio/:productId` with `requestIdRef` stale-response protection on rapid switching and a `Posted on Etsy` status checkbox (`POST /api/products/bulk-listed`).
- `studio-floating-bar` keeps `Save Draft`, `Approve`, `Pack (.zip)` (and conditional `Disk` when `exportDir` is set) visible as a sticky bottom bar on `activeTab === "copy"`.
- `studio-save-approve` persists draft edits and marks the draft approved in SQLite while updating the live `Etsy / Google / Pinterest SEO Scorecard` and protecting unsaved edits from silent background SSE refreshes.
- `studio-scenes-tab` switches to `Scenes` (`Queue Scenes` / `Generate Scenes` when `agentListening`, `Copy + Flow`, `Run Flow Direct` / `Fill N Missing`, `Prompts ($0)`, `Brief`, `Download Flow ZIP`, conditional `Clean Scenes (.zip)`, `Flow Agent Brief` / `Separate Slots` toggle, dropzone, and conditional `Save Prompt Pack` when `promptSlots.length > 0`) without console errors.
- `studio-supplier-details` exposes `Supplier` (`REF`/`SIZING` pins) and `Details` (`Build Sheet`, `Copy to Shop`, `Reset Built`) tabs.
- `studio-drawers-focus` opens `ListingRailDrawer` (`Listings`, `z-50`, `backdrop-blur-sm`), `Expand Focus` modal (`z-40`, `backdrop-blur-md`), and `AgentQueueDrawer` (`z-40`, `backdrop-blur-sm`), all closing on `Escape`.

## How to get to it (user POV)

- Click a product card from `2. My Products` (`/catalog`).
- Click `3. Listing Notebook` in the sidebar, or navigate directly to `<url>/studio/<productId>`.

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- At least one product exists (seed via `verify-studio.mjs seed-product --title "Verify Ceramic Lamp" --quote "18.50"` if needed).

- **Open product, check SEO Scorecard, floating bar, drawers, Escape, Scenes tab, and Approve draft.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/studio/<productId>" },
    { "action": "waitText", "text": "Verify Ceramic Lamp" },
    { "action": "waitText", "text": "Etsy / Google / Pinterest SEO Scorecard" },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "scroll", "y": 800 },
    { "action": "assertVisible", "name": "Approve" },
    { "action": "clickButton", "name": "Listings", "exact": true },
    { "action": "assertVisible", "name": "Close listings drawer" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "clickButton", "name": "Expand Focus", "exact": true },
    { "action": "assertVisible", "name": "Close Focus" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "clickButton", "name": "Scenes", "exact": true },
    { "action": "waitText", "text": "Scenes & $0 I2I Prompts" },
    { "action": "screenshot", "file": "studio-scenes.png" },
    { "action": "clickButton", "name": "Copy", "exact": true },
    { "action": "fillLabel", "label": "Description", "value": "Handmade ceramic table lamp with warm ambient glow for bedside and desk styling." },
    { "action": "clickButton", "name": "Approve", "exact": true },
    { "action": "waitText", "text": "Listing approved!" },
    { "action": "screenshot", "file": "studio-notebook.png" },
    { "action": "snapshot", "file": "studio-notebook.json" }
  ]
  ```
- **Verify DB state.** Run `verify-studio.mjs db-check` and confirm `products` has `status: "approved"` and `listing_drafts` contains a row with `review_status: "approved"` and a non-null `quality_score`.

## Gotchas

- `createDraftSchema` enforces `description: z.string().min(1)`, so clicking `Save Draft` or `Approve` on a freshly seeded product without filling `Description` first returns HTTP `400`.
- The left pane only renders `ScrubberDropzone` when `sceneVariants.length === 0`; once clean scenes exist, the dropzone lives inside the `Scenes` tab.
- The sticky floating bar only renders on the `Copy` tab; switching to `Scenes`, `Supplier`, or `Details` hides it.
- The `Disk` export button only renders when `exportDir` is configured.
- `ListingRailDrawer` uses `z-50`, while `AgentQueueDrawer` and the `Expand Focus` modal use `z-40`. `AgentQueueDrawer` yields `Escape` whenever either its `ConfirmDialog` (`confirmMode !== null`) or `TaskFlowInspector` (`inspectedTaskId !== null`) is open.
- `Fill N Missing` replaces `Run Flow Direct` only when `missingSceneCount > 0 && sceneVariants.length > 0`.
- Freshly seeded products without a draft or generated scenes show empty/placeholder states until a draft is saved or a live agent processes the task.
