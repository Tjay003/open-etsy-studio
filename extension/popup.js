// ==========================================
// POPUP.JS — Extension Popup Orchestrator
// ==========================================

document.addEventListener("DOMContentLoaded", async () => {
  // Elements
  const userInitials = document.getElementById("user-initials");
  const workspaceName = document.getElementById("workspace-name");
  const accountHint = document.getElementById("account-hint");
  const shopSelect = document.getElementById("shop-select");
  const statusBanner = document.getElementById("popup-status");

  const tabBtnThis = document.getElementById("tab-btn-this");
  const tabBtnBulk = document.getElementById("tab-btn-bulk");
  const panelThis = document.getElementById("panel-this");
  const panelBulk = document.getElementById("panel-bulk");
  const queueCountBadge = document.getElementById("queue-count-badge");

  const tabTitle = document.getElementById("tab-title");
  const tabUrl = document.getElementById("tab-url");
  const thisMainCnt = document.getElementById("this-main-cnt");
  const thisVarCnt = document.getElementById("this-var-cnt");
  const thisDescCnt = document.getElementById("this-desc-cnt");
  const btnSendActive = document.getElementById("btn-send-active");
  const btnOpenSidepanel = document.getElementById("btn-open-sidepanel");
  const btnOpenSidepanelAlt = document.getElementById("btn-open-sidepanel-alt");
  const nextItemTarget = document.getElementById("next-item-target");

  const bulkPasteInput = document.getElementById("bulk-paste-input");
  const btnAddBulkPaste = document.getElementById("btn-add-bulk-paste");

  const queueCompletedStat = document.getElementById("queue-completed-stat");
  const queueTotalStat = document.getElementById("queue-total-stat");
  const queueTimeEst = document.getElementById("queue-time-est");
  const queueProgressBar = document.getElementById("queue-progress-bar");
  const btnQueueToggle = document.getElementById("btn-queue-toggle");
  const btnQueueRetry = document.getElementById("btn-queue-retry");
  const btnQueueClear = document.getElementById("btn-queue-clear");
  const queueListContainer = document.getElementById("queue-list-container");
  const emptyQueueMsg = document.getElementById("empty-queue-msg");

  const linkOpenStudio = document.getElementById("link-open-studio");

  function setStatus(message, type = "info") {
    if (!statusBanner) return;
    if (!message) {
      statusBanner.hidden = true;
      statusBanner.textContent = "";
      return;
    }
    statusBanner.hidden = false;
    statusBanner.className = `status-banner ${type === "ok" ? "ok" : type === "error" ? "error" : ""}`;
    statusBanner.textContent = message;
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

  async function openUniversalClipper() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.windowId) {
        await chrome.sidePanel.open({ windowId: tab.windowId });
        window.close();
      }
    } catch (err) {
      console.warn("Failed to open side panel:", err);
    }
  }

  if (btnOpenSidepanel) {
    btnOpenSidepanel.addEventListener("click", openUniversalClipper);
  }
  if (btnOpenSidepanelAlt) {
    btnOpenSidepanelAlt.addEventListener("click", openUniversalClipper);
  }

  // 1. Tab Navigation
  tabBtnThis.addEventListener("click", () => {
    tabBtnThis.classList.add("active");
    tabBtnBulk.classList.remove("active");
    panelThis.classList.add("active");
    panelBulk.classList.remove("active");
  });

  tabBtnBulk.addEventListener("click", () => {
    tabBtnBulk.classList.add("active");
    tabBtnThis.classList.remove("active");
    panelBulk.classList.add("active");
    panelThis.classList.remove("active");
  });

  // 2. Load Synced Local Studio Session
  let currentSession = null;
  async function loadSession() {
    const data = await chrome.storage.local.get(["studioSession"]);
    currentSession = data.studioSession || null;

    if (currentSession && currentSession.localToken) {
      const studioUrl = currentSession.studioUrl || "http://127.0.0.1:4321";
      workspaceName.textContent = "Local Studio Connected";
      accountHint.textContent = studioUrl.replace(/^https?:\/\//, "");
      userInitials.textContent = "LS";

      // Populate Shop Profiles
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
          if (shop.id === currentSession.activeShop?.id) {
            opt.selected = true;
          }
          shopSelect.appendChild(opt);
        });
      }

      nextItemTarget.textContent = formatItemNum(shopNextNumber(currentSession.activeShop));
      linkOpenStudio.href = `${studioUrl}/catalog`;
    } else {
      workspaceName.textContent = "Local Studio";
      accountHint.textContent = "Open localhost:4321 to auto-pair";
      userInitials.textContent = "LS";
      linkOpenStudio.href = "http://127.0.0.1:4321/catalog";
    }
  }

  await loadSession();

  // Handle Shop profile switch from extension
  shopSelect.addEventListener("change", async () => {
    if (!currentSession) return;
    const chosenShopId = shopSelect.value;
    const chosenShop = (currentSession.shopProfiles || []).find((s) => s.id === chosenShopId);
    if (chosenShop) {
      currentSession.activeShop = chosenShop;
      await chrome.storage.local.set({ studioSession: currentSession });
      nextItemTarget.textContent = formatItemNum(shopNextNumber(chosenShop));
    }
  });

  // 3. Inspect Active Tab
  async function inspectActiveTab() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab || !activeTab.url) {
        tabTitle.textContent = "No active tab";
        btnSendActive.disabled = true;
        return;
      }

      const isAli =
        activeTab.url.includes("aliexpress.com/item") ||
        activeTab.url.includes("aliexpress.us/item");

      if (!isAli) {
        tabTitle.textContent = "Non-AliExpress site";
        tabUrl.textContent = "Use Universal Clipper (Side Panel) for any site";
        btnSendActive.disabled = true;
        if (btnOpenSidepanelAlt) btnOpenSidepanelAlt.style.display = "block";
        return;
      }
      if (btnOpenSidepanelAlt) btnOpenSidepanelAlt.style.display = "none";

      tabTitle.textContent = "Supplier product detected";
      tabUrl.textContent = activeTab.url.replace(/^https?:\/\//, "").split("?")[0];
      btnSendActive.disabled = false;

      chrome.tabs.sendMessage(activeTab.id, { action: "getPreviewCounts" }, (res) => {
        if (!chrome.runtime.lastError && res && res.counts) {
          thisMainCnt.textContent = res.counts.main;
          thisVarCnt.textContent = res.counts.variation;
          thisDescCnt.textContent = res.counts.description;
        }
      });
    } catch (err) {
      console.warn("inspectActiveTab error:", err);
    }
  }

  await inspectActiveTab();

  // 4. Send Active Tab to Local Studio via background worker
  btnSendActive.addEventListener("click", () => {
    setStatus("");
    if (!currentSession?.localToken) {
      setStatus("Open localhost:4321 to auto-pair with Local Studio first.", "error");
      return;
    }

    btnSendActive.disabled = true;
    btnSendActive.textContent = "⏳ Scraping & Sending...";

    chrome.runtime.sendMessage({ action: "HARVEST_ACTIVE_TAB" }, async (res) => {
      btnSendActive.disabled = false;
      if (res && res.success) {
        const label = formatItemNum(res.itemNumber);
        btnSendActive.textContent = res.wasRestored
          ? `✓ Restored ${label}!`
          : `✓ Saved as ${label}!`;
        setStatus(`Saved to Local Studio as ${label}.`, "ok");

        if (currentSession?.activeShop) {
          const currentNum = shopNextNumber(currentSession.activeShop);
          currentSession.activeShop.next_item_number = currentNum + 1;
          await chrome.storage.local.set({ studioSession: currentSession });
          nextItemTarget.textContent = formatItemNum(currentNum + 1);
        }
        setTimeout(() => {
          btnSendActive.textContent = `⚡ Send to Studio as ${nextItemTarget.textContent}`;
        }, 3000);
      } else {
        btnSendActive.textContent = "⚡ Send to Studio";
        setStatus("Failed to ingest product: " + (res?.error || "Unknown error"), "error");
      }
    });
  });

  // 5. Add to Bulk Queue
  btnAddBulkPaste.addEventListener("click", () => {
    setStatus("");
    const raw = bulkPasteInput.value.trim();
    if (!raw) return;

    const urls = raw
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter((u) => u.length > 0 && u.includes("aliexpress"));

    if (urls.length === 0) {
      setStatus("No valid AliExpress URLs found. Paste links matching aliexpress.com/item/...", "error");
      return;
    }

    chrome.runtime.sendMessage(
      { action: "ENQUEUE_BULK_URLS", urls, autoStart: true },
      (res) => {
        if (res && res.success) {
          bulkPasteInput.value = "";
          setStatus(`Queued ${res.count} URL${res.count === 1 ? "" : "s"}.`, "ok");
          tabBtnBulk.click();
          renderQueue();
        } else {
          setStatus("Error enqueuing URLs: " + (res?.error || "Unknown"), "error");
        }
      }
    );
  });

  // 6. Render Bulk Queue State
  async function renderQueue() {
    const res = await chrome.storage.local.get(["bulkHarvestQueue"]);
    const queue = res.bulkHarvestQueue || { status: "idle", items: [] };

    const total = queue.items.length;
    const completed = queue.items.filter((i) => i.status === "completed").length;
    const failed = queue.items.filter((i) => i.status === "failed").length;

    queueCountBadge.textContent = total;
    queueCompletedStat.textContent = completed;
    queueTotalStat.textContent = total;

    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    queueProgressBar.style.width = `${pct}%`;

    if (queue.status === "running") {
      btnQueueToggle.textContent = "Pause";
      const remaining = total - completed;
      queueTimeEst.textContent = `~${Math.ceil((remaining * 15) / 60)} min left`;
    } else if (queue.status === "paused") {
      btnQueueToggle.textContent = "Resume";
      queueTimeEst.textContent = "Queue paused";
    } else if (total > 0 && completed === total) {
      btnQueueToggle.textContent = "Finished";
      queueTimeEst.textContent = "All done";
    } else {
      btnQueueToggle.textContent = "Start";
      queueTimeEst.textContent = "Queue idle";
    }

    if (failed > 0) {
      btnQueueRetry.style.display = "block";
      btnQueueRetry.textContent = `Retry ${failed} failed`;
    } else {
      btnQueueRetry.style.display = "none";
    }

    if (total === 0) {
      emptyQueueMsg.style.display = "block";
      queueListContainer.innerHTML = "";
      queueListContainer.appendChild(emptyQueueMsg);
      return;
    }

    emptyQueueMsg.style.display = "none";
    queueListContainer.innerHTML = "";

    queue.items.forEach((item) => {
      const row = document.createElement("div");
      const isRunning =
        item.status === "scraping" ||
        item.status === "opening_tab" ||
        item.status === "uploading";
      row.className = `queue-item-row ${isRunning ? "running" : ""}`;

      let dotClass = "waiting";
      let dotText = "";
      let note = "Waiting";

      if (item.status === "completed") {
        dotClass = "done";
        dotText = "✓";
        note = `Sent as ${formatItemNum(item.itemNumber)} · M ${item.counts?.main || 0} · V ${item.counts?.variation || 0} · D ${item.counts?.description || 0}`;
      } else if (isRunning) {
        dotClass = "running";
        dotText = "…";
        note = "Harvesting in background tab...";
      } else if (item.status === "failed") {
        dotClass = "failed";
        dotText = "!";
        note = item.error || "Failed during scrape";
      }

      const dot = document.createElement("span");
      dot.className = `queue-dot ${dotClass}`;
      dot.textContent = dotText;

      const info = document.createElement("div");
      info.className = "queue-item-info";

      const urlEl = document.createElement("span");
      urlEl.className = "queue-item-url";
      urlEl.textContent = item.cleanUrl || item.rawUrl || "";

      const noteEl = document.createElement("span");
      noteEl.className = "queue-item-note";
      noteEl.textContent = note;

      info.append(urlEl, noteEl);
      row.append(dot, info);

      if (item.itemNumber) {
        const tag = document.createElement("span");
        tag.className = "queue-item-tag";
        tag.style.color = "var(--accent-text)";
        tag.textContent = formatItemNum(item.itemNumber);
        row.appendChild(tag);
      }

      queueListContainer.appendChild(row);
    });
  }

  // Queue controls
  btnQueueToggle.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "GET_QUEUE_STATE" }, (res) => {
      const q = res?.queue;
      if (q?.status === "running") {
        chrome.runtime.sendMessage({ action: "PAUSE_QUEUE" }, renderQueue);
      } else {
        chrome.runtime.sendMessage({ action: "RESUME_QUEUE" }, renderQueue);
      }
    });
  });

  btnQueueRetry.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "RETRY_FAILED_QUEUE" }, renderQueue);
  });

  btnQueueClear.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "CLEAR_QUEUE" }, renderQueue);
  });

  await renderQueue();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local") {
      if (changes.bulkHarvestQueue) {
        renderQueue();
      }
      if (changes.studioSession) {
        loadSession();
      }
    }
  });
});
