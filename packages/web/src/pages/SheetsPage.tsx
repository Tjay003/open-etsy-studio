import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FolderOutput,
  Loader2,
  RefreshCw,
  Sheet as SheetIcon,
  X,
} from "lucide-react";
import {
  APPS_SCRIPT_WEBHOOK_HINT,
  buildListingExportZip,
  formatItemNumber,
  GOOGLE_APPS_SCRIPT_TEMPLATE,
  isAppsScriptWebhookUrl,
  listingExportToast,
  writeListingXlsx,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import type { ProductListItem, ShopRecord } from "../lib/types";
import { triggerBlobDownload } from "../lib/upload";

export interface SheetsPageProps {
  activeShop: ShopRecord | null;
  exportDir?: string | null;
  refreshToken: number;
  onStatusRefresh: () => Promise<void>;
  onToast: (toast: {
    tone: "ok" | "info" | "error" | "progress";
    title: string;
    detail?: string;
    progressPercent?: number;
  }) => void;
}

function isProductApproved(p: ProductListItem): boolean {
  return Boolean(
    p.hasApprovedDraft ||
      p.latestDraft?.review_status === "approved" ||
      p.status === "approved" ||
      p.status === "published",
  );
}

export function SheetsPage({
  activeShop,
  exportDir = null,
  refreshToken,
  onStatusRefresh,
  onToast,
}: SheetsPageProps) {
  const [products, setProducts] = useState<ProductListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [webhookInput, setWebhookInput] = useState(activeShop?.google_sheets_webhook_url ?? "");
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [scriptVersion, setScriptVersion] = useState<number | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [savingDisk, setSavingDisk] = useState<string | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const prevRefreshTokenRef = useRef(refreshToken);

  useEffect(() => {
    setWebhookInput(activeShop?.google_sheets_webhook_url ?? "");
    setScriptVersion(null);
  }, [activeShop?.id, activeShop?.google_sheets_webhook_url]);

  useEffect(() => {
    if (!templateOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTemplateOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [templateOpen]);

  const activeShopId = activeShop?.id ?? null;

  const loadProducts = useCallback(async (opts?: { silent?: boolean }) => {
    if (!activeShopId) {
      setProducts([]);
      setLoading(false);
      return;
    }
    if (!opts?.silent) setLoading(true);
    try {
      const res = await studioApi.listProducts({ shopId: activeShopId, status: "all" });
      setProducts(res.products ?? []);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not load products",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [activeShopId, onToast]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    if (prevRefreshTokenRef.current === refreshToken) return;
    prevRefreshTokenRef.current = refreshToken;
    void loadProducts({ silent: true });
  }, [refreshToken, loadProducts]);

  const approvedProducts = products.filter(isProductApproved);
  const pendingProducts = approvedProducts.filter((p) => !p.last_synced_at);
  const syncedProducts = approvedProducts.filter((p) => Boolean(p.last_synced_at));
  const totalScenes = products.reduce((sum, p) => sum + (p.sceneCount ?? 0), 0);
  const webhookConfigured = Boolean(activeShop?.google_sheets_webhook_url?.trim());

  const handleSaveWebhook = async () => {
    if (!activeShop) return;
    const trimmed = webhookInput.trim();
    if (trimmed && !isAppsScriptWebhookUrl(trimmed)) {
      onToast({ tone: "error", title: "Invalid webhook URL", detail: APPS_SCRIPT_WEBHOOK_HINT });
      return;
    }
    setSavingWebhook(true);
    try {
      await studioApi.updateShop(activeShop.id, { google_sheets_webhook_url: trimmed });
      await onStatusRefresh();
      setScriptVersion(null);
      onToast({
        tone: "ok",
        title: trimmed ? "Google Sheets webhook saved" : "Google Sheets webhook cleared",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save webhook",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!activeShop) return;
    setTestingWebhook(true);
    try {
      const res = await studioApi.testSheetsWebhook(activeShop.id, webhookInput.trim() || undefined);
      setScriptVersion(res.version);
      onToast({
        tone: "ok",
        title: res.version ? `Connected (Apps Script v${res.version})` : "Webhook connected!",
        detail: res.message,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Connection test failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleSync = async (productIds?: string[]) => {
    if (!activeShop) return;
    if (productIds?.length === 1) setSyncingId(productIds[0]);
    else setSyncingAll(true);
    try {
      const res = await studioApi.syncSheets(activeShop.id, productIds);
      onToast({
        tone: "ok",
        title: `Synced ${res.syncedCount} listing(s) to Google Sheets`,
        detail:
          res.skippedCount > 0 ? `${res.skippedCount} skipped (not approved yet).` : undefined,
      });
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Sheets sync failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSyncingAll(false);
      setSyncingId(null);
    }
  };

  const handleDownloadZip = async (productIds: string[]) => {
    if (productIds.length === 0) return;
    setExporting(true);
    try {
      const rows = await studioApi.getExportListingData(productIds);
      const mode = rows.length === 1 ? "single" : "batch";
      const result = await buildListingExportZip(rows, {
        mode,
        shopName: activeShop?.shop_name,
        fetchBytes: studioApi.fetchBytes,
        writeXlsx: writeListingXlsx,
        onProgress: ({ done, total }) => {
          onToast({
            tone: "progress",
            title: "Packing listing export…",
            detail: `Verified ${done}/${total} clean photos`,
            progressPercent: total > 0 ? Math.round((done / total) * 100) : 100,
          });
        },
      });
      triggerBlobDownload(result.bytes, result.fileName, "application/zip");
      onToast(listingExportToast(result, mode));
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Export failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setExporting(false);
    }
  };

  const handleSaveToDisk = async (productIds: string[], key: string) => {
    if (productIds.length === 0) return;
    setSavingDisk(key);
    try {
      const res = await studioApi.saveExportToDisk({ productIds, format: "both" });
      onToast({
        tone: "ok",
        title: `Saved ${res.productCount} listing(s) to PC folder`,
        detail: res.savedPath,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Save to disk failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingDisk(null);
    }
  };

  const handleCopyScript = async () => {
    await navigator.clipboard.writeText(GOOGLE_APPS_SCRIPT_TEMPLATE).catch(() => {});
    setCopiedScript(true);
    window.setTimeout(() => setCopiedScript(false), 2000);
    onToast({ tone: "ok", title: "Apps Script v4 template copied" });
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Step 4 · Export &amp; Sync</p>
          <h1 className="font-display text-2xl font-bold text-ink">Export &amp; Google Sheets</h1>
          <p className="mt-1 text-sm text-muted">
            Push approved listings to Google Sheets via Apps Script v4, download clean ZIP packs, or
            save directly to your PC export folder.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setTemplateOpen(true)}
          className="btn-secondary min-h-[38px] text-xs"
        >
          <Code2 size={14} aria-hidden="true" />
          <span>Apps Script v4 Template</span>
        </button>
      </header>

      {/* Summary Stats */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card p-4">
          <div className="mono-head">Approved Ready</div>
          <div className="mt-1 font-display text-2xl font-bold text-ink">
            {approvedProducts.length}
          </div>
        </div>
        <div className="card p-4">
          <div className="mono-head">Pending Sync</div>
          <div className="mt-1 font-display text-2xl font-bold text-warn-fg">
            {pendingProducts.length}
          </div>
        </div>
        <div className="card p-4">
          <div className="mono-head">Synced</div>
          <div className="mt-1 font-display text-2xl font-bold text-ok-fg">
            {syncedProducts.length}
          </div>
        </div>
        <div className="card p-4">
          <div className="mono-head">Clean Scenes</div>
          <div className="mt-1 font-display text-2xl font-bold text-ink">{totalScenes}</div>
        </div>
      </section>

      {/* Webhook Configuration */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SheetIcon size={17} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-ink">
              Google Sheets Webhook — {activeShop?.shop_name ?? "No shop"}
            </h2>
          </div>
          {scriptVersion !== null && (
            <span className="chip border-line bg-ok-bg text-ok-fg">
              Connected · v{scriptVersion}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            value={webhookInput}
            onChange={(e) => setWebhookInput(e.target.value)}
            placeholder="https://script.google.com/macros/s/.../exec"
            className="input min-h-[38px] flex-1 font-mono text-xs"
          />
          <button
            type="button"
            disabled={savingWebhook || !activeShop}
            onClick={() => void handleSaveWebhook()}
            className="btn-primary min-h-[38px] text-xs"
          >
            {savingWebhook ? <Loader2 size={13} className="animate-spin" /> : null}
            <span>Save URL</span>
          </button>
          <button
            type="button"
            disabled={testingWebhook || !webhookInput.trim()}
            onClick={() => void handleTestWebhook()}
            className="btn-secondary min-h-[38px] text-xs"
          >
            {testingWebhook ? <Loader2 size={13} className="animate-spin" /> : null}
            <span>Test Connection</span>
          </button>
        </div>

        <p className="text-xs text-muted">
          Note: Because Open Etsy Studio runs locally on <code className="font-mono">127.0.0.1</code>,
          Google Apps Script syncs listing text, SEO tags, prices, and alt texts — export scrubbed
          photos locally using <strong>Download (.zip)</strong> or your{" "}
          <Link to="/agent" className="font-bold text-accent-text hover:underline">
            Direct Export Folder
          </Link>
          .
        </p>
      </section>

      {/* Bulk Export Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold text-ink">
          Shop Listings ({products.length})
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingAll || !webhookConfigured || pendingProducts.length === 0}
            onClick={() => void handleSync(pendingProducts.map((p) => p.id))}
            className="btn-primary min-h-[36px] text-xs"
          >
            {syncingAll ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>Sync Pending ({pendingProducts.length})</span>
          </button>
          <button
            type="button"
            disabled={exporting || approvedProducts.length === 0}
            onClick={() => void handleDownloadZip(approvedProducts.map((p) => p.id))}
            className="btn-secondary min-h-[36px] text-xs"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            <span>Download Approved (.zip)</span>
          </button>
          {exportDir && (
            <button
              type="button"
              disabled={savingDisk !== null || approvedProducts.length === 0}
              onClick={() =>
                void handleSaveToDisk(
                  approvedProducts.map((p) => p.id),
                  "all",
                )
              }
              className="btn-secondary min-h-[36px] text-xs"
            >
              {savingDisk === "all" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <FolderOutput size={13} />
              )}
              <span>Save All to Disk</span>
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <section className="overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-sm">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
            <Loader2 size={16} className="animate-spin" />
            <span>Loading listings…</span>
          </div>
        ) : products.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted">
            No products in this shop yet. Add products to start exporting.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b-2 border-line bg-bg-2 font-mono text-[11px] uppercase text-muted">
                <tr>
                  <th className="px-4 py-2.5">Item</th>
                  <th className="px-4 py-2.5">Title</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Scenes</th>
                  <th className="px-4 py-2.5">Last Synced</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair">
                {products.map((p) => {
                  const approved = isProductApproved(p);
                  const displayTitle = p.latestDraft?.title || p.title;
                  return (
                    <tr key={p.id} className="hover:bg-bg/50">
                      <td className="px-4 py-3 font-mono font-bold text-ink">
                        {formatItemNumber(p.item_number)}
                      </td>
                      <td className="max-w-[280px] px-4 py-3">
                        <Link
                          to={`/studio/${p.id}`}
                          className="line-clamp-1 font-semibold text-ink hover:text-accent-text"
                        >
                          {displayTitle}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`chip border-line ${
                            p.status === "published"
                              ? "bg-ok-bg text-ok-fg"
                              : approved
                                ? "bg-info-bg text-info-fg"
                                : "bg-bg-2 text-muted"
                          }`}
                        >
                          {p.status === "published"
                            ? "Published"
                            : approved
                              ? "Approved"
                              : "Needs approval"}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-muted">{p.sceneCount ?? 0}</td>
                      <td className="px-4 py-3 font-mono text-[11px] text-muted">
                        {p.last_synced_at
                          ? new Date(p.last_synced_at).toLocaleString()
                          : approved
                            ? "Pending"
                            : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={!webhookConfigured || !approved || syncingId === p.id}
                            onClick={() => void handleSync([p.id])}
                            className="btn-secondary min-h-[28px] px-2 text-[11px]"
                          >
                            {syncingId === p.id ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <RefreshCw size={11} />
                            )}
                            <span>Sync</span>
                          </button>
                          <button
                            type="button"
                            disabled={exporting}
                            onClick={() => void handleDownloadZip([p.id])}
                            className="btn-secondary min-h-[28px] px-2 text-[11px]"
                          >
                            <Download size={11} />
                            <span>ZIP</span>
                          </button>
                          {exportDir && (
                            <button
                              type="button"
                              disabled={savingDisk === p.id}
                              onClick={() => void handleSaveToDisk([p.id], p.id)}
                              className="btn-secondary min-h-[28px] px-2 text-[11px]"
                            >
                              {savingDisk === p.id ? (
                                <Loader2 size={11} className="animate-spin" />
                              ) : (
                                <FolderOutput size={11} />
                              )}
                              <span>Disk</span>
                            </button>
                          )}
                          <Link
                            to={`/studio/${p.id}`}
                            aria-label={`Open ${displayTitle}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-hair bg-card text-muted hover:border-line hover:text-ink"
                          >
                            <ExternalLink size={12} />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Apps Script Template Modal */}
      {templateOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-sm"
          onClick={() => setTemplateOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Google Apps Script v4 Template"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-lg"
          >
            <div className="flex items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-3">
              <h2 className="font-display text-base font-bold text-ink">
                Google Apps Script v4 Template
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyScript()}
                  className="btn-primary min-h-[32px] px-3 text-xs"
                >
                  {copiedScript ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedScript ? "Copied" : "Copy Code"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTemplateOpen(false)}
                  aria-label="Close modal"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink"
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="space-y-3 overflow-y-auto p-5">
              <ol className="space-y-1 text-xs text-muted">
                <li>1. Open your Google Sheet → <strong>Extensions → Apps Script</strong>.</li>
                <li>2. Replace the contents with the script below and click <strong>Deploy → New deployment → Web app</strong>.</li>
                <li>3. Set access to <strong>Anyone</strong>, copy the <code className="font-mono text-ink">/exec</code> URL, and paste it above.</li>
              </ol>
              <pre className="max-h-[420px] overflow-auto rounded-control border-2 border-line bg-terminal-bg p-4 font-mono text-[11px] leading-relaxed text-terminal-fg">
                {GOOGLE_APPS_SCRIPT_TEMPLATE}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
