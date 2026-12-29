// ==========================================
// BACKGROUND.JS — MV3 Service Worker
// Description Interceptor, Local Ingest & Bulk Harvest Queue
// ==========================================

function getCleanUrlPath(urlStr) {
  if (!urlStr) return "";
  try {
    const url = new URL(urlStr);
    return url.origin + url.pathname;
  } catch (e) {
    return urlStr;
  }
}

// The only origins allowed to hand the extension a local Studio pairing token.
// Must match the studio-bridge matches in manifest.json.
const STUDIO_ORIGINS = [
  "http://localhost:4321",
  "http://127.0.0.1:4321",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
const DEFAULT_STUDIO_URL = "http://127.0.0.1:4321";

function isStudioOrigin(origin) {
  return typeof origin === "string" && STUDIO_ORIGINS.includes(origin);
}

/** Studio base URL for API calls; a stored studioUrl off the allowlist is ignored. */
function getStudioUrl(session) {
  const url = (session && session.studioUrl ? String(session.studioUrl) : "").replace(/\/+$/, "");
  return isStudioOrigin(url) ? url : DEFAULT_STUDIO_URL;
}

function hasLocalSession(session) {
  return Boolean(session && typeof session.localToken === "string" && session.localToken.trim());
}

function studioHeaders(session) {
  return {
    "Content-Type": "application/json",
    "X-Studio-Token": session.localToken,
  };
}

function formatSpecsAsNotes(specs) {
  if (!specs || typeof specs !== "object") return "";
  const entries = Object.entries(specs).filter(([k, v]) => k && v);
  if (entries.length === 0) return "";
  return ["SPECS:", ...entries.map(([k, v]) => `- ${k}: ${v}`)].join("\n");
}

function extractAliExpressId(urlStr) {
  if (!urlStr) return "";
  const match = urlStr.match(/\/item\/(\d+)\.html/i) || urlStr.match(/\/item\/(\d+)/i);
  return match ? match[1] : "";
}

function isAllowedAliDomain(urlStr) {
  try {
    const hostname = new URL(urlStr).hostname.toLowerCase();
    return (
      hostname.endsWith("aliexpress.com") ||
      hostname.endsWith("aliexpress.us") ||
      hostname.endsWith("alicdn.com") ||
      hostname.endsWith("aliexpress-media.com")
    );
  } catch (e) {
    return false;
  }
}

function cleanDescImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  let imgUrl = rawUrl
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .trim();

  imgUrl = imgUrl
    .replace(/_\d+x\d+[^.]*\.(jpg|png|jpeg|webp)/i, ".$1")
    .replace(/_\d+x\d+.*$/, "")
    .replace(/_Q\d+.*$/, "")
    .replace(/_\.webp$/i, "");

  if (imgUrl.startsWith("//")) {
    imgUrl = "https:" + imgUrl;
  } else if (/^http:\/\//i.test(imgUrl)) {
    imgUrl = "https://" + imgUrl.slice(7);
  }

  const lower = imgUrl.toLowerCase();
  if (
    !imgUrl.startsWith("http") ||
    lower.includes(".svg") ||
    lower.includes(".gif") ||
    lower.includes("avatar") ||
    lower.includes("icon") ||
    lower.includes("1x1")
  ) {
    return "";
  }

  return imgUrl;
}

function extractImagesFromDescHtml(html) {
  if (!html || typeof html !== "string") return [];
  const normalizedHtml = html.replace(/\\u002F/gi, "/").replace(/\\\//g, "/");
  const regex =
    /(?:https?:)?\/\/[^\s"'<>\\]*?(?:alicdn\.com|aliexpress-media\.com)[^\s"'<>\\]*?(?:\.(?:jpg|png|jpeg|webp)|\/kf\/[a-zA-Z0-9_-]+)[^\s"'<>\\]*/gi;
  const images = new Set();
  let m;
  while ((m = regex.exec(normalizedHtml)) !== null) {
    const cleaned = cleanDescImageUrl(m[0]);
    if (cleaned) {
      images.add(cleaned);
    }
  }
  return Array.from(images);
}

async function cacheInterceptedDescImages(tabId, cleanTabUrl, imgArray) {
  if (!tabId || !Array.isArray(imgArray) || imgArray.length === 0) return;
  const cacheKey = `desc_${tabId}`;
  const existing = await chrome.storage.session.get([cacheKey]);
  const cacheData = existing[cacheKey] || {};
  let mergedImages;
  if (cacheData.tabUrl === cleanTabUrl) {
    mergedImages = new Set([...(cacheData.images || []), ...imgArray]);
  } else {
    mergedImages = new Set(imgArray);
  }
  await chrome.storage.session.set({
    [cacheKey]: {
      tabUrl: cleanTabUrl,
      images: Array.from(mergedImages),
      timestamp: Date.now(),
    },
  });
}

// ------------------------------------------
// 1. XHR DESCRIPTION IMAGE INTERCEPTION
// ------------------------------------------
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (!details.url) return;
    const url = details.url;
    const tabId = details.tabId;
    if (tabId === -1) return;

    let realDescUrl = url;
    try {
      const parsedUrl = new URL(url);
      const innerUrl = parsedUrl.searchParams.get("url");
      if (innerUrl) {
        realDescUrl = decodeURIComponent(innerUrl);
      }
    } catch (e) {}

    const isDescUrl =
      realDescUrl.includes("desc.htm") ||
      realDescUrl.includes("descriptionModule") ||
      realDescUrl.includes("/desc/") ||
      realDescUrl.includes("description");

    if (!isDescUrl) return;
    if (!isAllowedAliDomain(realDescUrl)) return;

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab || !tab.url) return;
      const cleanTabUrl = getCleanUrlPath(tab.url);

      fetch(realDescUrl, {
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.text();
        })
        .then((html) => {
          const imgArray = extractImagesFromDescHtml(html);
          if (imgArray.length > 0) {
            return cacheInterceptedDescImages(tabId, cleanTabUrl, imgArray);
          }
        })
        .catch((err) => {
          console.warn("[Background] Error parsing description HTML:", err.message);
        });
    });
  },
  {
    urls: [
      "*://*.alicdn.com/*desc*",
      "*://*.alicdn.com/*description*",
      "*://*.aliexpress-media.com/*desc*",
      "*://*.aliexpress-media.com/*description*",
      "*://*.aliexpress.com/*desc*",
      "*://*.aliexpress.com/*description*",
      "*://*.aliexpress.us/*desc*",
      "*://*.aliexpress.us/*description*",
      "*://fourier.aliexpress.com/*",
    ],
  }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`desc_${tabId}`);
});

async function getInterceptedDescImages(tabId, tabUrl) {
  if (!tabId) return [];
  try {
    const cleanRequestUrl = getCleanUrlPath(tabUrl);
    const cacheKey = `desc_${tabId}`;
    const result = await chrome.storage.session.get([cacheKey]);
    const cacheData = result[cacheKey] || {};
    if (Array.isArray(cacheData.images) && cacheData.images.length > 0) {
      if (!cleanRequestUrl || cacheData.tabUrl === cleanRequestUrl) {
        return cacheData.images;
      }
    }
  } catch (e) {}
  return [];
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else if (!res || !res.success) {
        reject(new Error(res?.error || `Failed to execute ${message.action}`));
      } else {
        resolve(res.data);
      }
    });
  });
}

async function harvestTabProduct(tabId, tabUrl) {
  let scrapedData = await sendTabMessage(tabId, { action: "scrapeProduct" });
  const interceptedDescImages = await getInterceptedDescImages(tabId, tabUrl);

  if (
    (!scrapedData.description_images || scrapedData.description_images.length === 0) &&
    interceptedDescImages.length === 0
  ) {
    scrapedData = await sendTabMessage(tabId, { action: "loadDescriptionImages" });
  }

  return scrapedData;
}

// ------------------------------------------
// 2. LOCAL STUDIO INGEST HELPERS
// ------------------------------------------
async function postExtensionIngest(payload, sessionOverride) {
  const localData = await chrome.storage.local.get(["studioSession"]);
  const session = sessionOverride || localData.studioSession;

  if (!hasLocalSession(session)) {
    throw new Error("Open http://127.0.0.1:4321 to auto-pair with Local Studio first.");
  }

  const studioUrl = getStudioUrl(session);
  const res = await fetch(`${studioUrl}/api/extension/ingest`, {
    method: "POST",
    headers: studioHeaders(session),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ingest failed (${res.status}): ${errText}`);
  }

  return res.json();
}

async function uploadScrapedProduct(scrapedData, tabUrl, tabId, options = {}) {
  const localData = await chrome.storage.local.get(["studioSession"]);
  const session = localData.studioSession;

  if (!hasLocalSession(session)) {
    throw new Error("Open http://127.0.0.1:4321 to auto-pair with Local Studio first.");
  }

  const interceptedDescImages = await getInterceptedDescImages(tabId, tabUrl);

  // Merge and deduplicate images across main, variation, and description buckets
  const mainUrls = [];
  const mainSet = new Set();
  for (const url of scrapedData.main_images || []) {
    if (url && !mainSet.has(url)) {
      mainSet.add(url);
      mainUrls.push(url);
    }
  }

  const variants = [];
  const varSet = new Set();
  for (const raw of scrapedData.variation_images || []) {
    const url = typeof raw === "object" && raw !== null ? raw.url || "" : String(raw || "");
    const name = typeof raw === "object" && raw !== null ? raw.name || "" : "";
    if (url && !varSet.has(url)) {
      varSet.add(url);
      variants.push({ url, name });
    }
  }

  const descUrls = [];
  const descSet = new Set();
  for (const url of [...(scrapedData.description_images || []), ...interceptedDescImages]) {
    if (url && !mainSet.has(url) && !varSet.has(url) && !descSet.has(url)) {
      descSet.add(url);
      descUrls.push(url);
    }
  }

  const images = [
    ...mainUrls.map((url) => ({ url, role: "main" })),
    ...descUrls.map((url) => ({ url, role: "description" })),
  ];

  const payload = {
    shopId: session.activeShop?.id || undefined,
    sourceUrl: getCleanUrlPath(tabUrl),
    title: scrapedData.title || "Untitled Product",
    descriptionText: scrapedData.description_text || "",
    price: scrapedData.price || "",
    notes: formatSpecsAsNotes(scrapedData.specs),
    images,
    variants,
    autoQueueTask: Boolean(options.autoQueueTask),
  };

  const data = await postExtensionIngest(payload, session);
  return {
    ...data,
    itemNumber: data.itemNumber || data.product?.item_number || data.product?.itemNumber,
    imageCounts: data.imageCounts || {
      main: mainUrls.length,
      variation: variants.length,
      description: descUrls.length,
    },
  };
}

async function uploadUniversalClip(clip) {
  const localData = await chrome.storage.local.get(["studioSession"]);
  const session = localData.studioSession;

  if (!hasLocalSession(session)) {
    throw new Error("Open http://127.0.0.1:4321 to auto-pair with Local Studio first.");
  }

  const payload = {
    shopId: clip.shopId || session.activeShop?.id || undefined,
    sourceUrl: clip.sourceUrl || "",
    title: clip.title || "Clipped Product",
    descriptionText: clip.descriptionText || "",
    price: clip.price || "",
    notes: clip.notes || "",
    images: Array.isArray(clip.images) ? clip.images : [],
    variants: Array.isArray(clip.variants) ? clip.variants : [],
    autoQueueTask: Boolean(clip.autoQueueTask),
  };

  const data = await postExtensionIngest(payload, session);
  return {
    ...data,
    studioUrl: getStudioUrl(session),
    itemNumber: data.itemNumber || data.product?.item_number || data.product?.itemNumber,
  };
}

// ------------------------------------------
// 3. BULK HARVEST QUEUE ENGINE
// ------------------------------------------
async function getQueueState() {
  const result = await chrome.storage.local.get(["bulkHarvestQueue"]);
  return (
    result.bulkHarvestQueue || {
      status: "idle",
      activeTabId: null,
      items: [],
    }
  );
}

async function setQueueState(state) {
  await chrome.storage.local.set({ bulkHarvestQueue: state });
}

// Chrome may stop the MV3 service worker at any time, killing in-flight work and
// timers. Items left mid-flight longer than this are re-queued; an alarm (which
// survives the worker) acts as a watchdog that resumes a running queue.
const MID_FLIGHT_STATUSES = ["opening_tab", "scraping", "uploading"];
const STALL_AFTER_MS = 3 * 60 * 1000;
const MAX_STALL_ATTEMPTS = 3;
const QUEUE_ALARM = "bulk-queue-tick";
// Chrome clamps alarms to 30 s, so the short gap between items stays a setTimeout.
const QUEUE_WATCHDOG_MINUTES = 0.5;
const ITEM_GAP_MS = 1500;

function setItemStatus(item, status) {
  item.status = status;
  item.updatedAt = Date.now();
}

function resetStalledItems(items, now) {
  return items.map((item) => {
    if (!MID_FLIGHT_STATUSES.includes(item.status)) return item;
    const since = item.updatedAt || item.startedAt || 0;
    if (now - since <= STALL_AFTER_MS) return item;
    const attempts = (item.attempts || 0) + 1;
    if (attempts >= MAX_STALL_ATTEMPTS) {
      return {
        ...item,
        status: "failed",
        attempts,
        error: `Stalled ${attempts} times`,
        tabId: null,
        updatedAt: now,
        finishedAt: now,
      };
    }
    return { ...item, status: "queued", attempts, tabId: null, updatedAt: now };
  });
}

async function recoverStalledItems(queue) {
  const next = resetStalledItems(queue.items, Date.now());
  let changed = false;
  for (let i = 0; i < next.length; i++) {
    if (next[i] === queue.items[i]) continue;
    changed = true;
    const orphanTabId = queue.items[i].tabId;
    if (orphanTabId) {
      try {
        await chrome.tabs.remove(orphanTabId);
      } catch (e) {}
    }
    console.warn(`[BulkQueue] Recovered stalled item ${queue.items[i].cleanUrl} -> ${next[i].status}`);
  }
  if (changed) {
    queue.items = next;
    queue.activeTabId = null;
    await setQueueState(queue);
  }
  return queue;
}

async function ensureQueueWatchdog() {
  if (!chrome.alarms) return;
  const existing = await chrome.alarms.get(QUEUE_ALARM);
  if (!existing) {
    await chrome.alarms.create(QUEUE_ALARM, { periodInMinutes: QUEUE_WATCHDOG_MINUTES });
  }
}

async function clearQueueWatchdog() {
  if (!chrome.alarms) return;
  await chrome.alarms.clear(QUEUE_ALARM);
}

let isProcessingQueue = false;

async function processNextQueueItem() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;
  try {
    await processQueueItemOnce();
  } finally {
    isProcessingQueue = false;
  }
}

async function processQueueItemOnce() {
  const queue = await recoverStalledItems(await getQueueState());
  if (queue.status !== "running") {
    await clearQueueWatchdog();
    return;
  }

  const pendingItemIndex = queue.items.findIndex((item) => item.status === "queued");
  if (pendingItemIndex === -1) {
    if (queue.items.some((item) => MID_FLIGHT_STATUSES.includes(item.status))) {
      await ensureQueueWatchdog();
      return;
    }
    queue.status = "completed";
    queue.activeTabId = null;
    await setQueueState(queue);
    await clearQueueWatchdog();
    console.log("[BulkQueue] All queued items processed!");
    return;
  }

  await ensureQueueWatchdog();
  const item = queue.items[pendingItemIndex];
  setItemStatus(item, "opening_tab");
  item.startedAt = Date.now();
  await setQueueState(queue);

  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: item.cleanUrl, active: false });
    item.tabId = tab.id;
    queue.activeTabId = tab.id;
    await setQueueState(queue);

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error("Tab navigation timed out after 30s"));
      }, 30000);

      function listener(tabId, changeInfo) {
        if (tabId === tab.id && changeInfo.status === "complete") {
          chrome.tabs.onUpdated.removeListener(listener);
          clearTimeout(timeout);
          resolve(true);
        }
      }
      chrome.tabs.onUpdated.addListener(listener);
    });

    // Wait 2200ms for client hydration (SKU variants & gallery thumbnails)
    await new Promise((r) => setTimeout(r, 2200));

    setItemStatus(item, "scraping");
    await setQueueState(queue);

    const harvestResponse = await harvestTabProduct(tab.id, item.cleanUrl);

    setItemStatus(item, "uploading");
    await setQueueState(queue);

    const uploadRes = await uploadScrapedProduct(harvestResponse, item.cleanUrl, tab.id, {
      autoQueueTask: Boolean(item.autoQueueCopy),
    });

    setItemStatus(item, "completed");
    item.itemNumber = uploadRes.itemNumber;
    item.counts = uploadRes.imageCounts;
    item.copyQueued = Boolean(uploadRes.taskIds?.length || uploadRes.taskQueued || uploadRes.task);
    item.finishedAt = Date.now();
  } catch (err) {
    console.error(`[BulkQueue] Failed to harvest item ${item.cleanUrl}:`, err);
    setItemStatus(item, "failed");
    item.error = err.message || "Failed";
    item.finishedAt = Date.now();
  } finally {
    if (tab?.id) {
      try {
        await chrome.tabs.remove(tab.id);
      } catch (e) {}
    }
    queue.activeTabId = null;
    await setQueueState(queue);

    setTimeout(() => {
      processNextQueueItem();
    }, ITEM_GAP_MS);
  }
}

// ------------------------------------------
// 4. MESSAGE ROUTER
// ------------------------------------------
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "STUDIO_AUTH_SYNC") {
    // Only local Open Etsy Studio origins may hand over a pairing token.
    const origin = sender && sender.origin;
    if (!isStudioOrigin(origin) || !request.session || typeof request.session !== "object") {
      console.warn("[Background] Ignored STUDIO_AUTH_SYNC from untrusted origin:", origin);
      sendResponse({ ok: false, error: "Untrusted origin" });
      return true;
    }
    const claimed = String(request.session.studioUrl || "").replace(/\/+$/, "");
    chrome.storage.local.set({
      studioSession: {
        authenticated: true,
        localMode: request.session.localMode !== false,
        localToken: request.session.localToken,
        workspace: request.session.workspace || { id: "local", name: "Local Studio" },
        activeShop: request.session.activeShop || null,
        shopProfiles: Array.isArray(request.session.shopProfiles)
          ? request.session.shopProfiles
          : [],
        studioUrl: isStudioOrigin(claimed) ? claimed : origin,
        syncedAt: request.session.syncedAt || Date.now(),
      },
    });
    console.log("[Background] Local Studio session paired from:", origin);
    sendResponse({ ok: true });
    return true;
  }

  if (request.action === "get_desc_images") {
    const tabId = request.tabId ?? sender.tab?.id;
    getInterceptedDescImages(tabId, request.tabUrl).then((images) => {
      sendResponse({ images });
    });
    return true;
  }

  if (request.action === "FETCH_DESC_URL") {
    (async () => {
      try {
        const rawUrl = request.url;
        if (!rawUrl || !isAllowedAliDomain(rawUrl)) {
          sendResponse({ success: false, images: [], error: "Unsupported description URL domain" });
          return;
        }
        const res = await fetch(rawUrl, {
          headers: {
            Accept: "text/html,application/json,*/*",
          },
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const html = await res.text();
        const imgArray = extractImagesFromDescHtml(html);
        const tabId = request.tabId ?? sender.tab?.id;
        const cleanTabUrl = getCleanUrlPath(request.tabUrl || sender.tab?.url || "");
        if (imgArray.length > 0 && tabId) {
          await cacheInterceptedDescImages(tabId, cleanTabUrl, imgArray);
        }
        sendResponse({ success: true, images: imgArray });
      } catch (err) {
        sendResponse({ success: false, images: [], error: err.message });
      }
    })();
    return true;
  }

  if (request.action === "HARVEST_ACTIVE_TAB") {
    (async () => {
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeTab = tabs[0];
        if (!activeTab || !activeTab.id) {
          throw new Error("No active tab found");
        }

        const harvestRes = await harvestTabProduct(activeTab.id, activeTab.url);
        const uploadResult = await uploadScrapedProduct(harvestRes, activeTab.url, activeTab.id, {
          autoQueueTask: Boolean(request.autoQueueTask),
        });
        sendResponse({ success: true, ...uploadResult });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (request.action === "INGEST_UNIVERSAL_CLIP") {
    (async () => {
      try {
        const result = await uploadUniversalClip(request.payload || {});
        sendResponse({ success: true, ...result });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (request.action === "ENQUEUE_BULK_URLS") {
    (async () => {
      try {
        const { urls, autoStart = true, autoQueueCopy = false } = request;
        if (!Array.isArray(urls) || urls.length === 0) {
          throw new Error("No URLs provided");
        }

        const queue = await getQueueState();
        const newItems = urls
          .map((url) => url.trim())
          .filter((url) => Boolean(url))
          .map((url) => {
            const clean = getCleanUrlPath(url);
            const id = extractAliExpressId(url);
            return {
              id: crypto.randomUUID(),
              rawUrl: url,
              cleanUrl: clean,
              sourceProductId: id,
              status: "queued",
              updatedAt: Date.now(),
              autoQueueCopy: Boolean(autoQueueCopy),
              tabId: null,
            };
          });

        queue.items.push(...newItems);
        if (autoStart && queue.status !== "running") {
          queue.status = "running";
        }
        await setQueueState(queue);

        if (queue.status === "running") {
          processNextQueueItem();
        }

        sendResponse({ success: true, count: newItems.length });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (request.action === "PAUSE_QUEUE") {
    (async () => {
      const queue = await getQueueState();
      queue.status = "paused";
      await setQueueState(queue);
      sendResponse({ success: true });
    })();
    return true;
  }

  if (request.action === "RESUME_QUEUE") {
    (async () => {
      const queue = await getQueueState();
      queue.status = "running";
      await setQueueState(queue);
      processNextQueueItem();
      sendResponse({ success: true });
    })();
    return true;
  }

  if (request.action === "RETRY_FAILED_QUEUE") {
    (async () => {
      const queue = await getQueueState();
      queue.items.forEach((item) => {
        if (item.status === "failed") {
          setItemStatus(item, "queued");
          delete item.error;
          delete item.attempts;
        }
      });
      queue.status = "running";
      await setQueueState(queue);
      processNextQueueItem();
      sendResponse({ success: true });
    })();
    return true;
  }

  if (request.action === "CLEAR_QUEUE") {
    (async () => {
      const queue = await getQueueState();
      await clearQueueWatchdog();
      if (queue.activeTabId) {
        try {
          await chrome.tabs.remove(queue.activeTabId);
        } catch (e) {}
      }
      await setQueueState({ status: "idle", activeTabId: null, items: [] });
      sendResponse({ success: true });
    })();
    return true;
  }

  if (request.action === "GET_QUEUE_STATE") {
    getQueueState().then((state) => sendResponse({ success: true, queue: state }));
    return true;
  }
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name !== QUEUE_ALARM) return;
  return processNextQueueItem();
});
chrome.runtime?.onStartup?.addListener(() => {
  processNextQueueItem();
});
chrome.runtime?.onInstalled?.addListener(() => {
  processNextQueueItem();
});

// ------------------------------------------
// 5. UNIVERSAL CLIPPER CONTEXT MENU
// ------------------------------------------
chrome.runtime?.onInstalled?.addListener(() => {
  chrome.contextMenus?.removeAll?.(() => {
    chrome.contextMenus.create({
      id: "open-universal-clipper",
      title: "Clip to Open Etsy Studio",
      contexts: ["page", "selection", "image"],
    });
  });
});

chrome.contextMenus?.onClicked?.addListener(async (info, tab) => {
  if (info.menuItemId !== "open-universal-clipper" || !tab?.windowId) return;
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    const updates = {};
    if (info.selectionText && info.selectionText.trim()) {
      updates.pendingClipText = info.selectionText.trim();
      updates.pendingClipAt = Date.now();
    }
    if (info.srcUrl) {
      updates.pendingClipImage = info.srcUrl;
      updates.pendingClipAt = Date.now();
    }
    if (Object.keys(updates).length > 0) {
      await chrome.storage.session.set(updates);
    }
  } catch (err) {
    console.warn("[Background] Context menu sidePanel.open failed:", err);
  }
});
