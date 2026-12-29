export interface SchemaColumn {
  key: string;
  header: string;
}

export const SCHEMA_COLUMNS: SchemaColumn[] = [
  { key: "id", header: "ID" },
  { key: "title", header: "Title" },
  { key: "link", header: "Link" },
  { key: "edited_photo_ready", header: "Edited Photo Ready?" },
  { key: "status", header: "Status" },
  { key: "category", header: "Category" },
  { key: "etsy_title", header: "Etsy Title" },
  { key: "description", header: "Description" },
  { key: "tags", header: "Tags" },
  { key: "aliexpress_price", header: "Aliexpress Price" },
  { key: "quotation_price", header: "Quotation Price" },
  { key: "folder_name", header: "Folder Name" },
  { key: "last_synced", header: "Last Synced" },
  { key: "drive_folder", header: "Photos (Drive)" },
  { key: "alt_texts", header: "Alt Texts" },
  { key: "listing_price", header: "Sell Price" },
];

export const STATUS_OPTIONS = [
  "Draft",
  "Approved",
  "Published",
  "Archived",
  "Rejected",
] as const;

export type ListingStatusOption = (typeof STATUS_OPTIONS)[number];

/**
 * Google Apps Script v4 template: interactive table (checkboxes, status dropdown, exact column order)
 * plus optional Google Drive photo syncing. Note: in local-first Open Etsy Studio, Google Apps Script
 * cannot reach 127.0.0.1, so rows sync cleanly without remote image URLs; export photos via ZIP or Direct Export Folder.
 */
export const GOOGLE_APPS_SCRIPT_TEMPLATE = `/**
 * ==============================================================================
 * Open Etsy Studio — Google Sheets Webhook Script (v4 — Interactive Table)
 * ==============================================================================
 *
 * COLUMN ORDER:
 * 1. ID
 * 2. Title (Supplier Scraped Title)
 * 3. Link (Supplier / Source URL)
 * 4. Edited Photo Ready? (Interactive Checkbox Tickbox)
 * 5. Status (Interactive Dropdown: Draft, Approved, Published, Archived, Rejected)
 * 6. Category (Etsy Taxonomy Category)
 * 7. Etsy Title (Generated SEO Title)
 * 8. Description (Story & Specifications)
 * 9. Tags (13 SEO Tags)
 * 10. Aliexpress Price (Supplier Price)
 * 11. Quotation Price (Supplier Quote)
 * 12. Folder Name (Local Product Folder / Slug)
 * 13. Last Synced (Sync Timestamp)
 * 14. Photos (Drive) (Optional link when remote photos are supplied)
 * 15. Alt Texts (One line per photo, numbered like the photo files)
 * 16. Sell Price (Effective Etsy Sell Price)
 */

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ success: false, error: "Server busy: " + err.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, error: "Empty request body." })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var payload = JSON.parse(e.postData.contents);
    var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    var results = processListingSync(spreadsheet, payload);

    return ContentService.createTextOutput(
      JSON.stringify({
        success: true,
        message: "Successfully synchronized listing(s) to Google Sheets.",
        details: results
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    return ContentService.createTextOutput(
      JSON.stringify({ success: false, error: error.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  return ContentService.createTextOutput(
    JSON.stringify({
      status: "online",
      version: 4,
      message: "Open Etsy Studio Interactive Webhook is active and ready."
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

var SCHEMA_COLUMNS = [
  { key: "id", header: "ID" },
  { key: "title", header: "Title" },
  { key: "link", header: "Link" },
  { key: "edited_photo_ready", header: "Edited Photo Ready?" },
  { key: "status", header: "Status" },
  { key: "category", header: "Category" },
  { key: "etsy_title", header: "Etsy Title" },
  { key: "description", header: "Description" },
  { key: "tags", header: "Tags" },
  { key: "aliexpress_price", header: "Aliexpress Price" },
  { key: "quotation_price", header: "Quotation Price" },
  { key: "folder_name", header: "Folder Name" },
  { key: "last_synced", header: "Last Synced" },
  { key: "drive_folder", header: "Photos (Drive)" },
  { key: "alt_texts", header: "Alt Texts" },
  { key: "listing_price", header: "Sell Price" }
];

var CORE_COLUMN_COUNT = 13;
var STATUS_OPTIONS = ["Draft", "Approved", "Published", "Archived", "Rejected"];

function sanitizeTabName(raw) {
  var name = String(raw || "").trim();
  if (!name) name = "Listings";
  name = name.replace(/[\\\\/?*:\\[\\]]/g, "-").trim();
  return (name.length > 100 ? name.substring(0, 100).trim() : name) || "Listings";
}

function getOrCreateSheetForShop(spreadsheet, item) {
  var rawName = item.sheet_name || item.target_sheet || item.shop_name || item.folder_name || "Listings";
  var tabName = sanitizeTabName(rawName);
  var sheet = spreadsheet.getSheetByName(tabName);
  if (sheet) return sheet;

  var allSheets = spreadsheet.getSheets();
  for (var i = 0; i < allSheets.length; i++) {
    if (allSheets[i].getName().trim().toLowerCase() === tabName.toLowerCase()) {
      return allSheets[i];
    }
  }

  if (allSheets.length === 1 && (allSheets[0].getName() === "Sheet1" || allSheets[0].getName() === "Sheet 1")) {
    var firstSheet = allSheets[0];
    if (firstSheet.getLastRow() <= 1 && firstSheet.getLastColumn() <= 1) {
      firstSheet.setName(tabName);
      return firstSheet;
    }
  }

  return spreadsheet.insertSheet(tabName);
}

function processListingSync(spreadsheet, payload) {
  var items = Array.isArray(payload) ? payload : (Array.isArray(payload.items) ? payload.items : [payload]);
  var modifiedSheets = {};
  var results = [];

  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var sheet = getOrCreateSheetForShop(spreadsheet, item);
    ensureHeaderRow(sheet);
    var res = syncSingleItem(sheet, item);
    res.sheet_name = sheet.getName();
    results.push(res);
    modifiedSheets[sheet.getName()] = sheet;
  }

  for (var name in modifiedSheets) {
    if (modifiedSheets.hasOwnProperty(name)) {
      sortSheetByItemNumber(modifiedSheets[name]);
      applyColumnFormatting(modifiedSheets[name]);
    }
  }

  return results;
}

function ensureHeaderRow(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow === 0 || lastCol === 0) {
    var headers = SCHEMA_COLUMNS.map(function(col) { return col.header; });
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setFontWeight("bold");
    headerRange.setBackground("#1e293b");
    headerRange.setFontColor("#ffffff");
    sheet.setFrozenRows(1);
    return;
  }

  var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var nextCol = lastCol + 1;
  for (var i = 0; i < SCHEMA_COLUMNS.length; i++) {
    var isCore = i < CORE_COLUMN_COUNT;
    if (isCore ? i < lastCol : existing.indexOf(SCHEMA_COLUMNS[i].header) !== -1) continue;
    if (nextCol > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), 1);
    var cell = sheet.getRange(1, nextCol);
    cell.setValues([[SCHEMA_COLUMNS[i].header]]);
    cell.setFontWeight("bold");
    cell.setBackground("#1e293b");
    cell.setFontColor("#ffffff");
    nextCol++;
  }
}

function findColumn(sheet, key) {
  var header = SCHEMA_COLUMNS.filter(function(col) { return col.key === key; })[0].header;
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].indexOf(header) + 1;
}

function parseNumericItemNumber(val) {
  if (val === null || val === undefined || val === "") return 999999;
  if (typeof val === "number") return val;
  var match = String(val).trim().match(/(\\d+)/);
  if (match) {
    var parsed = parseInt(match[1], 10);
    if (!isNaN(parsed)) return parsed;
  }
  return 999999;
}

function isItemNumberMatch(valA, valB) {
  if (String(valA || "").trim().toLowerCase() === String(valB || "").trim().toLowerCase()) return true;
  var numA = parseNumericItemNumber(valA);
  var numB = parseNumericItemNumber(valB);
  return numA !== 999999 && numB !== 999999 && numA === numB;
}

function formatItemRow(item) {
  return [
    item.id || item.item_number || "",
    item.sourceTitle || item.title || "",
    item.source_url || item.link || "",
    Boolean(item.edited_photos_ready),
    item.status || "Draft",
    item.etsyCategory || item.category || "",
    item.etsyTitle || item.title || "",
    item.etsyDescription || item.description || "",
    item.etsyTags || item.tags || "",
    item.supplier_price || item.aliexpress_price || "",
    item.quotation_price || "",
    item.folder_name || "",
    item.last_synced || new Date().toISOString().replace("T", " ").substring(0, 19)
  ];
}

function sanitizeSheetCell(val) {
  if (typeof val === "string" && /^[=+\\-@\\t\\r]/.test(val)) {
    return "'" + val;
  }
  return val;
}

function writeItemRow(sheet, row, rowValues, item) {
  var safeRow = rowValues.map(sanitizeSheetCell);
  sheet.getRange(row, 1, 1, safeRow.length).setValues([safeRow]);
  var altCol = findColumn(sheet, "alt_texts");
  if (altCol > 0) sheet.getRange(row, altCol).setValues([[sanitizeSheetCell(item.alt_texts || "")]]);
  var sellCol = findColumn(sheet, "listing_price");
  if (sellCol > 0) sheet.getRange(row, sellCol).setValues([[sanitizeSheetCell(item.listing_price || "")]]);
  applyRowValidation(sheet, row);
}

function syncSingleItem(sheet, item) {
  var itemNum = item.id || item.item_number || "";
  var targetNumeric = parseNumericItemNumber(itemNum);
  var rowValues = formatItemRow(item);
  var lastRow = sheet.getLastRow();

  if (lastRow <= 1) {
    writeItemRow(sheet, 2, rowValues, item);
    return { action: "inserted", row: 2, item_number: itemNum };
  }

  var dataRange = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < dataRange.length; i++) {
    if (isItemNumberMatch(dataRange[i][0], itemNum)) {
      var targetRow = i + 2;
      writeItemRow(sheet, targetRow, rowValues, item);
      return { action: "updated", row: targetRow, item_number: itemNum };
    }
  }

  for (var j = 0; j < dataRange.length; j++) {
    if (parseNumericItemNumber(dataRange[j][0]) > targetNumeric) {
      var insertRowIndex = j + 2;
      sheet.insertRowBefore(insertRowIndex);
      writeItemRow(sheet, insertRowIndex, rowValues, item);
      return { action: "inserted_in_order", row: insertRowIndex, item_number: itemNum };
    }
  }

  var newRow = lastRow + 1;
  writeItemRow(sheet, newRow, rowValues, item);
  return { action: "appended", row: newRow, item_number: itemNum };
}

function applyRowValidation(sheet, row) {
  try {
    sheet.getRange(row, 4).insertCheckboxes();
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).setAllowInvalid(false).build();
    sheet.getRange(row, 5).setDataValidation(rule);
  } catch (err) {}
}

function applyColumnFormatting(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  try {
    var numRows = lastRow - 1;
    sheet.getRange(2, 4, numRows, 1).insertCheckboxes();
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).setAllowInvalid(false).build();
    sheet.getRange(2, 5, numRows, 1).setDataValidation(rule);
    sheet.getRange(2, 1, numRows, 1).setHorizontalAlignment("center");
    sheet.getRange(2, 4, numRows, 1).setHorizontalAlignment("center");
    sheet.getRange(2, 5, numRows, 1).setHorizontalAlignment("center");
    var altCol = findColumn(sheet, "alt_texts");
    if (altCol > 0) sheet.getRange(2, altCol, numRows, 1).setWrap(true);
  } catch (err) {}
}

function sortSheetByItemNumber(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow > 2 && lastCol > 0) {
    sheet.getRange(2, 1, lastRow - 1, lastCol).sort({ column: 1, ascending: true });
  }
}
`;
