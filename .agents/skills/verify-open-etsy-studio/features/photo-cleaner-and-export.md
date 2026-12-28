# Photo cleaner and export

Photo Cleaner (`/scrubber`) strips EXIF/IPTC/XMP/C2PA metadata locally, and Export & Google Sheets (`/sheets`) manages approved listing exports and optional webhook syncing.

## Sub-features

- `scrubber-render` renders the `Quick Metadata Cleaner` page with upload dropzone.
- `scrubber-clean` accepts an image upload, scrubs metadata via Sharp, and exposes a download action.
- `sheets-render` renders the `Export & Google Sheets` hub with approved/pending/synced counts.
- `sheets-export-controls` displays export controls cleanly even when no webhook URL is configured.

## How to get to it (user POV)

- Click `Shop Setup` → `Photo Cleaner` (`/scrubber`).
- Click `4. Export & Sheets` (`/sheets`).

## Driving it with verify-studio.mjs

Preconditions:

- Isolated server launched via `verify-studio.mjs launch` and setup completed.
- `verify-studio.mjs doctor` reports `"ok": true`.

- **Capture both routes.** Run `browser-run` with:
  ```json
  [
    { "action": "goto", "path": "/scrubber" },
    { "action": "waitText", "text": "Quick Metadata Cleaner" },
    { "action": "screenshot", "file": "scrubber.png" },
    { "action": "goto", "path": "/sheets" },
    { "action": "waitText", "text": "Export & Google Sheets" },
    { "action": "screenshot", "file": "sheets.png" }
  ]
  ```
- Confirm `"ok": true`, `"consoleErrors": []`, and `"exceptions": []`.

## Gotchas

- Do **not** configure or trigger a live external Google Sheets webhook URL during isolated verification.
- Testing direct-to-disk export (`POST /api/export/save-to-disk`) requires an `exportDir`; avoid writing to the user's real export folder during verification.
