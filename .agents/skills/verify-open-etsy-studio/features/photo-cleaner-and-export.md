# Photo cleaner and export

Photo Cleaner (`/scrubber`) strips EXIF/IPTC/XMP/ICC/C2PA metadata locally with an output format selector and forensics audit modal, and Export & Google Sheets (`/sheets`) manages approved listing exports, Apps Script v4 setup, and optional webhook syncing.

## Sub-features

- `scrubber-render` renders the `Quick Metadata Cleaner` page with output format selector (`keep`, `jpeg`, `png`, `webp`) and upload dropzone (`Download All (.zip)` and `Clear` appear once `results.length > 0`).
- `scrubber-clean` accepts an image upload, scrubs metadata via Sharp, exposes a download action, and opens the before/after `Audit` forensics modal (`ForensicsAuditModal`).
- `sheets-render` renders the `Export & Google Sheets` hub with 4 summary stat cards (`Approved Ready`, `Pending Sync`, `Synced`, `Clean Scenes`) and the `Apps Script v4 Template` modal (closing via button or `Escape`).
- `sheets-export-controls` displays webhook setup (`Save URL`, `Test Connection`), export controls (`Sync Pending (N)`, `Download Approved (.zip)`, per-row `Sync` / `ZIP`, and conditional `Save All to Disk` / per-row `Disk` when `exportDir` is set) even when no webhook URL is configured.

## How to get to it (user POV)

- Click `Show Setup Tabs` → `Photo Cleaner` (`/scrubber`).
- Click `4. Export & Sheets` (`/sheets`).

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Capture both routes and Apps Script modal.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/scrubber" },
    { "action": "waitText", "text": "Quick Metadata Cleaner" },
    { "action": "screenshot", "file": "scrubber.png" },
    { "action": "goto", "path": "/sheets" },
    { "action": "waitText", "text": "Export & Google Sheets" },
    { "action": "clickButton", "name": "Apps Script v4 Template" },
    { "action": "waitText", "text": "Google Apps Script v4 Template" },
    { "action": "pressKey", "key": "Escape" },
    { "action": "screenshot", "file": "sheets.png" }
  ]
  ```
- Confirm `"ok": true`, `"consoleErrors": []`, and `"exceptions": []`.

## Gotchas

- `verify-studio.mjs browser-run` does not have a file-input upload step yet, so report `scrubber-clean` (actual file drop + Sharp scrub) as unverified via browser automation unless tested separately via API/vitest.
- `Save All to Disk` and per-row `Disk` buttons are hidden unless `exportDir` is configured.
- Do **not** configure or trigger a live external Google Sheets webhook URL during isolated verification.
- Avoid writing direct-to-disk exports (`POST /api/export/save-to-disk`) to the user's real export folder during verification.
