// ==========================================
// SIDEPANEL.JS — Universal Product Clipper
// ==========================================

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const MAX_UPLOAD_BYTES = 3.5 * 1024 * 1024;
const STUDIO_ORIGINS = [
  "http://localhost:4321",
  "http://127.0.0.1:4321",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
const DEFAULT_STUDIO_URL = "http://127.0.0.1:4321";

function getStudioUrl(session) {
  const url = (session?.studioUrl ? String(session.studioUrl) : "").replace(/\/+$/, "");
  return STUDIO_ORIGINS.includes(url) ? url : DEFAULT_STUDIO_URL;
}

function createJobId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `job_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function shopDisplayName(shop) {
  return shop?.shop_name || shop?.shopName || shop?.name || "Default Shop";
}

function shopNextNumber(shop) {
  return shop?.next_item_number || shop?.nextItemNumber || 1;
}

function formatItemNum(num) {
  if (typeof num === "string" && num.trim()) {
    return num.startsWith("#") ? num : `#${num}`;
  }
  return `#${String(num || 1).padStart(3, "0")}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to encode image"));
    reader.readAsDataURL(blob);
  });
}

function buildClipSnapshot({
  title,
  notes,
  sourceUrl,
  price,
  descriptionText,
  orderedItems,
  studioUrl,
  shopId,
}) {
  const items = Array.isArray(orderedItems)
    ? orderedItems.map((i) => ({
        url: i.url || "",
        blob: i.blob || null,
        filename: i.filename || "image.jpg",
        isSizing: Boolean(i.isSizing),
      }))
    : [];
  return {
    id: createJobId(),
    title: (title || "").trim() || "Clipped Product",
    notes: notes || "",
    sourceUrl: sourceUrl || "",
    price: price || "",
    descriptionText: descriptionText || "",
    items,
    studioUrl,
    shopId: shopId || undefined,
    status: "queued",
    totalCount: items.length,
    productId: null,
    itemNumber: null,
    error: null,
  };
}

function summarizeUploadQueue(jobs) {
  const summary = { active: 0, queued: 0, done: 0, failed: 0, total: 0 };
  if (!Array.isArray(jobs)) return summary;
  for (const job of jobs) {
    summary.total++;
    if (job.status === "uploading") summary.active++;
    else if (job.status === "queued") summary.queued++;
    else if (job.status === "done") summary.done++;
    else if (job.status === "error") summary.failed++;
  }
  return summary;
}

/**
 * Injected into any active tab to extract generic product metadata & full-res images.
 * Must be completely self-contained (no external closures).
 */
function extractGenericPageData() {
  function absUrl(raw) {
    if (!raw || typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return "";
    try {
      return new URL(trimmed, location.href).href;
    } catch {
      return "";
    }
  }

  function pickLargestSrcset(srcset) {
    if (!srcset || typeof srcset !== "string") return "";
    let bestUrl = "";
    let bestScore = -1;
    srcset.split(",").forEach((entry) => {
      const parts = entry.trim().split(/\s+/);
      if (!parts[0]) return;
      const descriptor = parts[1] || "1x";
      let score = 1;
      if (descriptor.endsWith("w")) score = parseInt(descriptor, 10) || 1;
      else if (descriptor.endsWith("x")) score = (parseFloat(descriptor) || 1) * 1000;
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = parts[0];
      }
    });
    return bestUrl;
  }

  function isJunkImage(url) {
    const lower = url.toLowerCase();
    return (
      lower.includes(".svg") ||
      lower.includes(".ico") ||
      lower.includes("1x1") ||
      lower.includes("spacer") ||
      lower.includes("pixel") ||
      lower.includes("sprite") ||
      lower.includes("favicon") ||
      lower.includes("/logo") ||
      lower.includes("avatar")
    );
  }

  function findProductJsonLd() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || "");
        const stack = Array.isArray(parsed) ? [...parsed] : [parsed];
        while (stack.length > 0) {
          const node = stack.shift();
          if (!node || typeof node !== "object") continue;
          if (Array.isArray(node["@graph"])) stack.push(...node["@graph"]);
          const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
          if (types.some((t) => typeof t === "string" && t.toLowerCase().includes("product"))) {
            return node;
          }
        }
      } catch {
        // Ignore invalid JSON-LD blocks
      }
    }
    return null;
  }

  const ld = findProductJsonLd();
  const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
  const h1Text = document.querySelector("h1")?.innerText?.trim() || "";
  const title = (ld?.name || ogTitle || h1Text || document.title || "").trim();

  let price = "";
  const offers = Array.isArray(ld?.offers) ? ld.offers[0] : ld?.offers;
  if (offers?.price) {
    price = offers.priceCurrency ? `${offers.priceCurrency} ${offers.price}` : String(offers.price);
  }
  if (!price) {
    const priceEl = document.querySelector('[itemprop="price"], [data-testid*="price"], .price, .product-price');
    const rawPrice = priceEl?.getAttribute("content") || priceEl?.textContent || "";
    const match = rawPrice.match(/(?:USD|US\$|\$|€|£|¥|PHP|₱)\s?\d[\d,]*(?:\.\d{1,2})?/i);
    if (match) price = match[0].trim();
  }

  const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute("content") || "";
  const descEl = document.querySelector(
    '[itemprop="description"], #productDescription, .product-description, [data-testid*="description"]'
  );
  const description = (ld?.description || descEl?.innerText || metaDesc || "").trim().slice(0, 4000);

  const specs = {};
  const addSpec = (k, v) => {
    const key = String(k || "").replace(/\s+/g, " ").replace(/[:：]+$/, "").trim();
    const val = String(v || "").replace(/\s+/g, " ").trim();
    if (!key || !val || key.length > 60 || val.length > 240) return;
    if (Object.keys(specs).length < 60 && !(key in specs)) {
      specs[key] = val;
    }
  };

  document.querySelectorAll("table tr").forEach((tr) => {
    const cells = tr.querySelectorAll("th, td");
    if (cells.length === 2) {
      addSpec(cells[0].innerText, cells[1].innerText);
    }
  });

  document.querySelectorAll("dl").forEach((dl) => {
    const dts = dl.querySelectorAll("dt");
    dts.forEach((dt) => {
      const dd = dt.nextElementSibling;
      if (dd && dd.tagName === "DD") {
        addSpec(dt.innerText, dd.innerText);
      }
    });
  });

  document.querySelectorAll("li").forEach((li) => {
    if (li.children.length > 2) return;
    const txt = (li.innerText || "").trim();
    const idx = txt.indexOf(":");
    if (idx > 1 && idx < 45) {
      addSpec(txt.slice(0, idx), txt.slice(idx + 1));
    }
  });

  const imageSet = new Set();
  const pushImg = (raw) => {
    const full = absUrl(raw);
    if (full && /^https?:\/\//i.test(full) && !isJunkImage(full)) {
      imageSet.add(full);
    }
  };

  if (ld?.image) {
    const ldImages = Array.isArray(ld.image) ? ld.image : [ld.image];
    ldImages.forEach((item) => {
      if (typeof item === "string") pushImg(item);
      else if (item?.url) pushImg(item.url);
    });
  }

  const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute("content");
  if (ogImg) pushImg(ogImg);

  document.querySelectorAll("img").forEach((img) => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w < 200 || h < 200) return;

    const candidates = [
      img.getAttribute("data-zoom-image"),
      img.getAttribute("data-large_image"),
      img.getAttribute("data-original"),
      img.getAttribute("data-src"),
      pickLargestSrcset(img.getAttribute("srcset") || img.getAttribute("data-srcset")),
      img.currentSrc,
      img.getAttribute("src"),
    ];
    for (const c of candidates) {
      if (c) {
        pushImg(c);
        break;
      }
    }
  });

  return {
    url: location.href,
    title,
    price,
    description,
    specs,
    images: Array.from(imageSet).slice(0, 40),
  };
}

document.addEventListener("DOMContentLoaded", async () => {
  const userInitials = document.getElementById("user-initials");
  const workspaceName = document.getElementById("workspace-name");
  const accountHint = document.getElementById("account-hint");
  const shopSelect = document.getElementById("shop-select");
  const linkOpenStudio = document.getElementById("link-open-studio");

  const btnScanTab = document.getElementById("btn-scan-tab");
  const btnClearAll = document.getElementById("btn-clear-all");
  const statusBanner = document.getElementById("clipper-status");

  const inputTitle = document.getElementById("clip-title");
  const inputPrice = document.getElementById("clip-price");
  const inputUrl = document.getElementById("clip-url");
  const inputNotes = document.getElementById("clip-notes");
  const specsCountEl = document.getElementById("specs-count");

  const imgCountEl = document.getElementById("img-count");
  const btnSelectAll = document.getElementById("btn-select-all");
  const btnSelectNone = document.getElementById("btn-select-none");
  const fileInput = document.getElementById("file-input");
  const dropZone = document.getElementById("drop-zone");
  const imgGrid = document.getElementById("img-grid");
  const btnSendClip = document.getElementById("btn-send-clip");
  const nextItemTarget = document.getElementById("next-item-target");

  const queuePanel = document.getElementById("upload-queue-panel");
  const btnQueueToggle = document.getElementById("btn-queue-toggle");
  const queueSummaryEl = document.getElementById("queue-summary");
  const queueChevron = document.getElementById("queue-chevron");
  const btnClearDone = document.getElementById("btn-clear-done");
  const queueList = document.getElementById("upload-queue-list");

  let currentSession = null;
  let scannedSpecs = {};
  let scannedDescription = "";
  let trayItems = []; // { id, previewUrl, url?, blob?, filename, source: 'page'|'clip', selected: boolean }
  let referenceId = null;
  let sizingIds = new Set();
  let uploadQueue = [];
  let isProcessingQueue = false;
  let queueExpanded = true;

  function setStatus(message, type = "info") {
    if (!message) {
      statusBanner.hidden = true;
      statusBanner.textContent = "";
      return;
    }
    statusBanner.hidden = false;
    statusBanner.className = `status-banner ${type === "ok" ? "ok" : type === "error" ? "error" : ""}`;
    statusBanner.textContent = message;
  }

  function updateNextItemLabel() {
    const baseNum = shopNextNumber(currentSession?.activeShop);
    const activeShopId = currentSession?.activeShop?.id;
    const pendingBeforeCreate = uploadQueue.filter(
      (j) =>
        !j.productId &&
        (j.status === "queued" || j.status === "uploading") &&
        (!activeShopId || j.shopId === activeShopId)
    ).length;
    nextItemTarget.textContent = formatItemNum(baseNum + pendingBeforeCreate);
  }

  async function loadSession() {
    const data = await chrome.storage.local.get(["studioSession"]);
    currentSession = data.studioSession || null;

    if (currentSession?.localToken) {
      const studioUrl = getStudioUrl(currentSession);
      workspaceName.textContent = "Local Studio Connected";
      accountHint.textContent = studioUrl.replace(/^https?:\/\//, "");
      userInitials.textContent = "LS";

      shopSelect.innerHTML = "";
      const shops = Array.isArray(currentSession.shopProfiles)
        ? currentSession.shopProfiles
        : [];
      if (shops.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "Default Shop";
        shopSelect.appendChild(opt);
      } else {
        shops.forEach((shop) => {
          const opt = document.createElement("option");
          opt.value = shop.id;
          opt.textContent = shopDisplayName(shop);
          if (shop.id === currentSession.activeShop?.id) opt.selected = true;
          shopSelect.appendChild(opt);
        });
      }

      linkOpenStudio.href = `${studioUrl}/catalog`;
      updateNextItemLabel();
    } else {
      workspaceName.textContent = "Local Studio";
      accountHint.textContent = "Open localhost:4321 to auto-pair";
      userInitials.textContent = "LS";
      linkOpenStudio.href = `${DEFAULT_STUDIO_URL}/catalog`;
      updateNextItemLabel();
    }
  }

  await loadSession();

  shopSelect.addEventListener("change", async () => {
    if (!currentSession) return;
    const chosen = (currentSession.shopProfiles || []).find((s) => s.id === shopSelect.value);
    if (chosen) {
      currentSession.activeShop = chosen;
      await chrome.storage.local.set({ studioSession: currentSession });
      updateNextItemLabel();
    }
  });

  function renderTray() {
    const selectedCount = trayItems.filter((i) => i.selected).length;
    imgCountEl.textContent = `${selectedCount} selected`;
    imgGrid.innerHTML = "";

    if (!trayItems.some((i) => i.id === referenceId)) {
      referenceId = trayItems.find((i) => i.selected)?.id || trayItems[0]?.id || null;
    }

    trayItems.forEach((item) => {
      const card = document.createElement("div");
      card.className = `img-card ${item.selected ? "selected" : ""}`;

      const img = document.createElement("img");
      img.src = item.previewUrl;
      img.alt = item.filename;

      const check = document.createElement("span");
      check.className = "img-check";
      check.textContent = item.selected ? "✓" : "";

      const star = document.createElement("button");
      star.type = "button";
      star.className = `img-star ${item.id === referenceId ? "active" : ""}`;
      star.title = "Set as primary reference image";
      star.textContent = "★";
      star.addEventListener("click", (e) => {
        e.stopPropagation();
        referenceId = item.id;
        item.selected = true;
        renderTray();
      });

      const sizingBtn = document.createElement("button");
      sizingBtn.type = "button";
      sizingBtn.className = `img-sizing ${sizingIds.has(item.id) ? "active" : ""}`;
      sizingBtn.title = "Pin as sizing/dimension chart";
      sizingBtn.textContent = "📐";
      sizingBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (sizingIds.has(item.id)) {
          sizingIds.delete(item.id);
        } else {
          if (sizingIds.size >= 5) {
            setStatus("You can pin up to 5 sizing images per listing.", "error");
            return;
          }
          sizingIds.add(item.id);
          item.selected = true;
        }
        renderTray();
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "img-remove";
      remove.title = "Remove image";
      remove.textContent = "×";
      remove.addEventListener("click", (e) => {
        e.stopPropagation();
        if (item.blob && item.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(item.previewUrl);
        }
        sizingIds.delete(item.id);
        trayItems = trayItems.filter((t) => t.id !== item.id);
        renderTray();
      });

      const badge = document.createElement("span");
      badge.className = "img-badge";
      badge.textContent = item.source === "clip" ? "CLIP" : "PAGE";

      card.addEventListener("click", () => {
        item.selected = !item.selected;
        renderTray();
      });

      card.append(img, check, sizingBtn, star, remove, badge);
      imgGrid.appendChild(card);
    });
  }

  function addBlobImage(blob, filename = "clip.png") {
    const previewUrl = URL.createObjectURL(blob);
    const id = crypto.randomUUID();
    trayItems.unshift({
      id,
      previewUrl,
      blob,
      filename,
      source: "clip",
      selected: true,
    });
    if (!referenceId) referenceId = id;
    renderTray();
  }

  function addPageImageUrl(url) {
    if (!url || trayItems.some((t) => t.url === url)) return false;
    const id = crypto.randomUUID();
    const cleanName = url.split("/").pop()?.split("?")[0] || "image.jpg";
    trayItems.push({
      id,
      previewUrl: url,
      url,
      filename: cleanName.slice(0, 60) || "image.jpg",
      source: "page",
      selected: true,
    });
    if (!referenceId) referenceId = id;
    return true;
  }

  async function consumePendingContextClip() {
    try {
      const pending = await chrome.storage.session.get(["pendingClipText", "pendingClipImage"]);
      let changed = false;

      if (pending.pendingClipText) {
        const prefix = inputNotes.value.trim() ? `${inputNotes.value.trim()}\n\n` : "";
        inputNotes.value = `${prefix}${pending.pendingClipText}`;
        await chrome.storage.session.remove("pendingClipText");
        setStatus("Appended highlighted text from page.", "ok");
        changed = true;
      }

      if (pending.pendingClipImage) {
        addPageImageUrl(pending.pendingClipImage);
        await chrome.storage.session.remove("pendingClipImage");
        renderTray();
        setStatus("Added image from page context menu.", "ok");
        changed = true;
      }

      if (changed) renderTray();
    } catch (err) {
      console.warn("consumePendingContextClip error:", err);
    }
  }

  await consumePendingContextClip();

  btnScanTab.addEventListener("click", async () => {
    btnScanTab.disabled = true;
    btnScanTab.textContent = "Scanning tab...";
    setStatus("");

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url) {
        throw new Error("No active tab found.");
      }
      if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
        throw new Error("Cannot scan browser system pages. Open a product webpage first.");
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractGenericPageData,
      });

      const data = results?.[0]?.result;
      if (!data) {
        throw new Error("Could not read page content.");
      }

      if (data.title) inputTitle.value = data.title;
      if (data.price) inputPrice.value = data.price;
      if (data.url) inputUrl.value = data.url;

      scannedSpecs = data.specs && typeof data.specs === "object" ? data.specs : {};
      scannedDescription = data.description || "";
      const specEntries = Object.entries(scannedSpecs);
      specsCountEl.textContent = `${specEntries.length} specs`;

      const lines = [];
      if (specEntries.length > 0) {
        lines.push("SPECS:");
        specEntries.forEach(([k, v]) => lines.push(`- ${k}: ${v}`));
      }
      if (scannedDescription) {
        if (lines.length > 0) lines.push("");
        lines.push("DESCRIPTION:", scannedDescription);
      }
      if (lines.length > 0) {
        inputNotes.value = lines.join("\n");
      }

      let addedImgs = 0;
      (data.images || []).forEach((imgUrl) => {
        if (addPageImageUrl(imgUrl)) addedImgs++;
      });
      renderTray();

      setStatus(
        `Scanned ${addedImgs} image${addedImgs === 1 ? "" : "s"} & ${specEntries.length} specs.`,
        "ok"
      );
    } catch (err) {
      setStatus(err?.message || "Failed to scan current tab.", "error");
    } finally {
      btnScanTab.disabled = false;
      btnScanTab.textContent = "🔍 Scan Current Tab";
    }
  });

  function resetComposer() {
    inputTitle.value = "";
    inputPrice.value = "";
    inputUrl.value = "";
    inputNotes.value = "";
    scannedSpecs = {};
    scannedDescription = "";
    specsCountEl.textContent = "0 specs";
    trayItems.forEach((item) => {
      if (item.blob && item.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(item.previewUrl);
      }
    });
    trayItems = [];
    referenceId = null;
    sizingIds = new Set();
    renderTray();
  }

  btnClearAll.addEventListener("click", () => {
    resetComposer();
    setStatus("");
  });

  btnSelectAll.addEventListener("click", () => {
    trayItems.forEach((i) => { i.selected = true; });
    renderTray();
  });

  btnSelectNone.addEventListener("click", () => {
    trayItems.forEach((i) => { i.selected = false; });
    renderTray();
  });

  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files || []);
    files.forEach((file) => {
      if (file.type.startsWith("image/")) {
        addBlobImage(file, file.name || "upload.png");
      }
    });
    fileInput.value = "";
  });

  document.addEventListener("paste", (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageItems = items.filter((it) => it.type && it.type.startsWith("image/"));
    if (imageItems.length === 0) return;

    e.preventDefault();
    imageItems.forEach((it, idx) => {
      const blob = it.getAsFile();
      if (blob) {
        const ext = (blob.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
        addBlobImage(blob, `snip-${Date.now()}-${idx}.${ext}`);
      }
    });
    setStatus(`Pasted ${imageItems.length} screenshot${imageItems.length > 1 ? "s" : ""}.`, "ok");
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("dragover");
  });
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    const files = Array.from(e.dataTransfer?.files || []);
    let count = 0;
    files.forEach((file) => {
      if (file.type.startsWith("image/")) {
        addBlobImage(file, file.name || "drop.png");
        count++;
      }
    });
    if (count > 0) setStatus(`Added ${count} dropped image${count > 1 ? "s" : ""}.`, "ok");
  });

  async function convertBlobViaCanvas(blob, filename) {
    const bitmap = await createImageBitmap(blob);
    const maxDim = 2048;
    let { width, height } = bitmap;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const jpegBlob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.86)
    );
    if (!jpegBlob) throw new Error(`Failed to encode ${filename}`);
    const safeName = filename.replace(/\.[^.]+$/, "") + ".jpg";
    return { blob: jpegBlob, filename: safeName };
  }

  async function serializeImageItem(item, index) {
    const role = index === 0 ? "main" : "description";
    if (item.blob) {
      let blob = item.blob;
      let filename = item.filename || "clip.png";
      if (blob.size > MAX_UPLOAD_BYTES || !ALLOWED_IMAGE_TYPES.has(blob.type)) {
        const converted = await convertBlobViaCanvas(blob, filename);
        blob = converted.blob;
        filename = converted.filename;
      }
      const dataUrl = await blobToDataUrl(blob);
      return { dataUrl, filename, role, isSizing: Boolean(item.isSizing) };
    }
    if (item.url) {
      return { url: item.url, filename: item.filename, role, isSizing: Boolean(item.isSizing) };
    }
    throw new Error(`Missing image data for ${item.filename}`);
  }

  function renderUploadQueue() {
    if (uploadQueue.length === 0) {
      queuePanel.hidden = true;
      queueList.innerHTML = "";
      return;
    }

    queuePanel.hidden = false;
    queuePanel.classList.toggle("collapsed", !queueExpanded);
    queueList.hidden = !queueExpanded;
    btnQueueToggle.setAttribute("aria-expanded", String(queueExpanded));
    queueChevron.textContent = queueExpanded ? "▾" : "▸";

    const summary = summarizeUploadQueue(uploadQueue);
    const parts = [];
    if (summary.active > 0) parts.push(`Sending ${summary.active}`);
    if (summary.queued > 0) parts.push(`Queued ${summary.queued}`);
    if (summary.done > 0) parts.push(`Done ${summary.done}`);
    if (summary.failed > 0) parts.push(`Failed ${summary.failed}`);
    queueSummaryEl.textContent = parts.join(" · ") || "Queue";
    btnClearDone.hidden = summary.done === 0;

    queueList.innerHTML = "";
    const orderedJobs = [...uploadQueue].reverse();
    for (const job of orderedJobs) {
      const row = document.createElement("div");
      row.className = "queue-item";

      const top = document.createElement("div");
      top.className = "queue-item-top";

      const titleEl = document.createElement("span");
      titleEl.className = "queue-item-title";
      titleEl.textContent = job.title;
      titleEl.title = job.title;

      const actions = document.createElement("div");
      actions.className = "queue-item-actions";

      const pill = document.createElement("span");
      pill.className = `queue-pill ${job.status}`;
      if (job.status === "queued") {
        pill.textContent = `Queued (${job.totalCount})`;
      } else if (job.status === "uploading") {
        pill.textContent = "Sending...";
      } else if (job.status === "done") {
        pill.textContent = job.itemNumber ? `Saved ${formatItemNum(job.itemNumber)}` : "Saved";
      } else {
        pill.textContent = "Failed";
      }
      actions.appendChild(pill);

      if (job.status === "done" && job.productId) {
        const openLink = document.createElement("a");
        openLink.className = "queue-link";
        openLink.href = `${job.studioUrl}/studio/${encodeURIComponent(job.productId)}`;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        openLink.textContent = "Open ↗";
        actions.appendChild(openLink);
      }

      if (job.status === "error") {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "queue-btn-tiny";
        retryBtn.textContent = "Retry";
        retryBtn.addEventListener("click", () => {
          job.status = "queued";
          job.error = null;
          updateNextItemLabel();
          renderUploadQueue();
          void processUploadQueue();
        });
        actions.appendChild(retryBtn);
      }

      if (job.status !== "uploading") {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "queue-btn-tiny";
        removeBtn.title = job.status === "queued" ? "Cancel queued upload" : "Dismiss";
        removeBtn.textContent = "×";
        removeBtn.addEventListener("click", () => {
          job.items = [];
          uploadQueue = uploadQueue.filter((j) => j.id !== job.id);
          updateNextItemLabel();
          renderUploadQueue();
        });
        actions.appendChild(removeBtn);
      }

      top.append(titleEl, actions);
      row.appendChild(top);

      if (job.status === "error" && job.error) {
        const errEl = document.createElement("div");
        errEl.className = "queue-item-error";
        errEl.textContent = job.error;
        row.appendChild(errEl);
      }

      queueList.appendChild(row);
    }
  }

  function sendIngestToBackground(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: "INGEST_UNIVERSAL_CLIP", payload }, (res) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!res || !res.success) {
          reject(new Error(res?.error || "Failed to send clip to Local Studio"));
          return;
        }
        resolve(res);
      });
    });
  }

  async function processUploadQueue() {
    if (isProcessingQueue) return;
    isProcessingQueue = true;

    try {
      while (true) {
        const job = uploadQueue.find((j) => j.status === "queued");
        if (!job) break;

        job.status = "uploading";
        job.error = null;
        renderUploadQueue();

        try {
          const images = [];
          for (let i = 0; i < job.items.length; i++) {
            images.push(await serializeImageItem(job.items[i], i));
          }

          const created = await sendIngestToBackground({
            shopId: job.shopId,
            sourceUrl: job.sourceUrl,
            title: job.title,
            descriptionText: job.descriptionText,
            price: job.price,
            notes: job.notes,
            images,
            variants: [],
            autoQueueTask: false,
          });

          job.productId = created.product?.id || null;
          job.itemNumber = created.itemNumber || created.product?.item_number || null;
          job.studioUrl = created.studioUrl || job.studioUrl;
          job.status = "done";
          job.items = [];

          if (currentSession?.activeShop && (!job.shopId || currentSession.activeShop.id === job.shopId)) {
            currentSession.activeShop.next_item_number =
              shopNextNumber(currentSession.activeShop) + 1;
            await chrome.storage.local.set({ studioSession: currentSession });
          }
          updateNextItemLabel();
          renderUploadQueue();
        } catch (err) {
          job.status = "error";
          job.error = err?.message || "Failed to send clipped product.";
          updateNextItemLabel();
          renderUploadQueue();
        }
      }
    } finally {
      isProcessingQueue = false;
      renderUploadQueue();
    }
  }

  btnQueueToggle.addEventListener("click", () => {
    queueExpanded = !queueExpanded;
    renderUploadQueue();
  });

  btnClearDone.addEventListener("click", () => {
    uploadQueue = uploadQueue.filter((j) => j.status !== "done");
    renderUploadQueue();
  });

  window.addEventListener("beforeunload", (e) => {
    if (uploadQueue.some((j) => j.status === "uploading" || j.status === "queued")) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  btnSendClip.addEventListener("click", () => {
    if (!currentSession?.localToken) {
      setStatus("Open localhost:4321 to auto-pair with Local Studio first.", "error");
      return;
    }

    const selected = trayItems.filter((i) => i.selected);
    if (selected.length === 0) {
      setStatus("Select, paste (Ctrl+V), or add at least 1 image.", "error");
      return;
    }

    const refIdx = selected.findIndex((i) => i.id === referenceId);
    const ordered = (
      refIdx > 0
        ? [selected[refIdx], ...selected.slice(0, refIdx), ...selected.slice(refIdx + 1)]
        : selected
    ).map((item) => ({ ...item, isSizing: sizingIds.has(item.id) }));

    const job = buildClipSnapshot({
      title: inputTitle.value.trim() || "Clipped Product",
      notes: inputNotes.value.trim(),
      sourceUrl: inputUrl.value.trim(),
      price: inputPrice.value.trim(),
      descriptionText: scannedDescription,
      orderedItems: ordered,
      studioUrl: getStudioUrl(currentSession),
      shopId: currentSession.activeShop?.id,
    });

    uploadQueue.push(job);
    resetComposer();
    updateNextItemLabel();
    renderUploadQueue();
    setStatus(
      `Queued "${job.title}" (${job.totalCount} image${job.totalCount > 1 ? "s" : ""}) — ready for next listing.`,
      "ok"
    );
    void processUploadQueue();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.studioSession) {
      loadSession();
    }
    if (area === "session" && (changes.pendingClipText || changes.pendingClipImage)) {
      consumePendingContextClip();
    }
  });
});
