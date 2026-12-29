// ==========================================
// STUDIO-BRIDGE.JS — Local Pairing Discovery Bridge
// ==========================================
// Injected into the local Open Etsy Studio web app tab.
// Synchronizes local pairing token, active shop, and shop profiles to the extension.

// Keep in sync with manifest.json "version".
const BRIDGE_VERSION = "1.0.0";

(async function initStudioBridge() {
  console.log("[Studio-Bridge] Injected on local Studio origin:", window.location.origin);

  async function syncSession() {
    try {
      const res = await fetch("/api/extension/session", {
        credentials: "same-origin",
      });
      if (!res.ok) {
        console.warn("[Studio-Bridge] /api/extension/session responded with:", res.status);
        return;
      }
      const data = await res.json();
      if (data && data.authenticated && data.localToken) {
        console.log("[Studio-Bridge] Local Studio session paired.");
        chrome.runtime.sendMessage({
          action: "STUDIO_AUTH_SYNC",
          session: {
            authenticated: true,
            localMode: data.localMode !== false,
            localToken: data.localToken,
            workspace: data.workspace || { id: "local", name: "Local Studio" },
            activeShop: data.activeShop || null,
            shopProfiles: Array.isArray(data.shopProfiles) ? data.shopProfiles : [],
            studioUrl: window.location.origin,
            syncedAt: Date.now(),
          },
        });
      } else {
        console.log("[Studio-Bridge] Local Studio session did not return a pairing token.");
      }
    } catch (err) {
      console.warn("[Studio-Bridge] Failed to fetch local session:", err);
    }
  }

  // Web app window.postMessage type -> background chrome.runtime action
  const QUEUE_ACTIONS = {
    STUDIO_HARVEST_BULK: "ENQUEUE_BULK_URLS",
    STUDIO_QUEUE_PAUSE: "PAUSE_QUEUE",
    STUDIO_QUEUE_RESUME: "RESUME_QUEUE",
    STUDIO_QUEUE_RETRY: "RETRY_FAILED_QUEUE",
    STUDIO_QUEUE_CLEAR: "CLEAR_QUEUE",
    STUDIO_QUEUE_GET_STATE: "GET_QUEUE_STATE",
  };

  function postQueueState(queue) {
    window.postMessage(
      { type: "STUDIO_QUEUE_STATE", queue: queue || { status: "idle", activeTabId: null, items: [] } },
      window.location.origin
    );
  }

  function relayQueueAction(action, data) {
    const message = { action };
    if (action === "ENQUEUE_BULK_URLS") {
      message.urls = Array.isArray(data.urls) ? data.urls : [];
      message.autoQueueCopy = Boolean(data.autoQueueCopy);
    }
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        window.postMessage(
          { type: "STUDIO_QUEUE_ERROR", error: chrome.runtime.lastError.message },
          window.location.origin
        );
        return;
      }
      if (response && response.success === false) {
        window.postMessage({ type: "STUDIO_QUEUE_ERROR", error: response.error }, window.location.origin);
      }
      if (action === "GET_QUEUE_STATE") {
        postQueueState(response && response.queue);
      } else {
        chrome.runtime.sendMessage({ action: "GET_QUEUE_STATE" }, (stateRes) => {
          if (!chrome.runtime.lastError) postQueueState(stateRes && stateRes.queue);
        });
      }
    });
  }

  // Mark document with extension connection status
  document.documentElement.setAttribute("data-etsy-extension-connected", "true");
  window.postMessage({ type: "ETSY_EXTENSION_PONG", version: BRIDGE_VERSION }, window.location.origin);

  // Initial sync on page load
  await syncSession();

  // Listen for explicit web app broadcast messages
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data && event.data.type === "STUDIO_AUTH_UPDATE") {
      console.log("[Studio-Bridge] Received STUDIO_AUTH_UPDATE from Studio window");
      syncSession();
    }
    if (event.data && event.data.type === "ETSY_EXTENSION_PING") {
      window.postMessage({ type: "ETSY_EXTENSION_PONG", version: BRIDGE_VERSION }, window.location.origin);
    }
    const queueAction = event.data && QUEUE_ACTIONS[event.data.type];
    if (queueAction) {
      relayQueueAction(queueAction, event.data);
    }
  });

  // Push live queue changes from the extension to the web app
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.bulkHarvestQueue) {
        postQueueState(changes.bulkHarvestQueue.newValue);
      }
    });
  }

  // Re-sync on document visibility change (e.g. user navigated back to Studio tab)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      syncSession();
    }
  });
})();
