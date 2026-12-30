import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  FolderOutput,
  ListChecks,
  Loader2,
  Minus,
  MoreHorizontal,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  buildListingExportZip,
  formatItemNumber,
  listingExportToast,
  resolveListedToggleStatus,
  writeListingXlsx,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { buildAgentCopyPrompt } from "../lib/prompts";
import {
  DEFAULT_GOOGLE_FLOW_CONFIG,
  type AgentTaskKind,
  type ProductCounts,
  type ProductFilterStatus,
  type ProductListItem,
  type ShopRecord,
} from "../lib/types";
import { triggerBlobDownload } from "../lib/upload";
import { BatchSceneUploadModal } from "../components/BatchSceneUploadModal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CopyToShopModal } from "../components/CopyToShopModal";
import { ProductCard } from "../components/ProductCard";
import { ScrapedDetailsModal } from "../components/ScrapedDetailsModal";

export interface CatalogPageProps {
  shops: ShopRecord[];
  activeShop: ShopRecord | null;
  exportDir?: string | null;
  agentListening?: boolean;
  refreshToken: number;
  onOpenQueue: () => void;
  onToast: (toast: { tone: "ok" | "info" | "error" | "progress"; title: string; detail?: string; progressPercent?: number }) => void;
}

const FILTER_OPTIONS: Array<{
  key: ProductFilterStatus;
  label: string;
  countKey?: keyof ProductCounts;
}> = [
  { key: "all", label: "All", countKey: "all" },
  { key: "draft", label: "Draft", countKey: "draft" },
  { key: "approved", label: "Approved", countKey: "approved" },
  { key: "published", label: "Listed", countKey: "published" },
  { key: "needs_flow", label: "Needs Flow" },
  { key: "trashed", label: "Trash", countKey: "trashed" },
];

const GENERATE_MODES: Array<{
  kind: AgentTaskKind;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    kind: "listing.full",
    label: "$0 Copy + Scenes",
    shortLabel: "Copy + I2I ($0)",
    hint: "Draft SEO copy + generate clean scenes",
  },
  {
    kind: "scene.flow",
    label: "Copy + Google Flow (/browser)",
    shortLabel: "Copy + Flow",
    hint: "Draft SEO copy + upload all refs & 1 prompt to Flow (Nano Banana 3 · 1:1 · x2 · 1k · Medium)",
  },
  {
    kind: "scene.prompts",
    label: "Copy + Prompt Pack",
    shortLabel: "Copy + Prompts",
    hint: "Draft copy + ready-to-paste Flow prompts",
  },
  {
    kind: "copywriting.create",
    label: "Copywriting Only",
    shortLabel: "Copy Only",
    hint: "Title, tags, category & description",
  },
];

export function CatalogPage({
  shops,
  activeShop,
  exportDir = null,
  agentListening = false,
  refreshToken,
  onOpenQueue,
  onToast,
}: CatalogPageProps) {
  const [statusFilter, setStatusFilter] = useState<ProductFilterStatus>("all");
  const [search, setSearch] = useState("");
  const [products, setProducts] = useState<ProductListItem[]>([]);
  const [counts, setCounts] = useState<ProductCounts>({
    all: 0,
    draft: 0,
    approved: 0,
    published: 0,
    trashed: 0,
  });
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [queueKind, setQueueKind] = useState<AgentTaskKind>("listing.full");
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const [bulkMenuOpen, setBulkMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingDisk, setSavingDisk] = useState(false);
  const [batchUploadOpen, setBatchUploadOpen] = useState(false);
  const [detailsProductId, setDetailsProductId] = useState<string | null>(null);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyPending, setCopyPending] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    mode: "trash" | "reset" | "delete-forever";
    productIds: string[];
  } | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const prevRefreshTokenRef = useRef(refreshToken);
  const splitMenuRef = useRef<HTMLDivElement>(null);
  const bulkMenuRef = useRef<HTMLDivElement>(null);
  const activeShopId = activeShop?.id ?? null;

  const loadProducts = useCallback(async (opts?: { silent?: boolean }) => {
    if (!activeShopId) {
      setProducts([]);
      setLoading(false);
      return;
    }
    if (!opts?.silent) setLoading(true);
    try {
      const res = await studioApi.listProducts({
        shopId: activeShopId,
        status: statusFilter,
        search,
      });
      setProducts(res.products ?? []);
      if (res.counts) setCounts(res.counts);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Failed to load products",
        detail: err instanceof Error ? err.message : "Server unreachable.",
      });
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [activeShopId, statusFilter, search, onToast]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    if (prevRefreshTokenRef.current === refreshToken) return;
    prevRefreshTokenRef.current = refreshToken;
    void loadProducts({ silent: true });
  }, [refreshToken, loadProducts]);

  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => products.some((p) => p.id === id)));
  }, [products]);

  useEffect(() => {
    if (selectedIds.length === 0) setBulkMenuOpen(false);
  }, [selectedIds.length]);

  useEffect(() => {
    if (!splitMenuOpen && !bulkMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (splitMenuOpen && splitMenuRef.current && !splitMenuRef.current.contains(target)) {
        setSplitMenuOpen(false);
      }
      if (bulkMenuOpen && bulkMenuRef.current && !bulkMenuRef.current.contains(target)) {
        setBulkMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSplitMenuOpen(false);
        setBulkMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [splitMenuOpen, bulkMenuOpen]);

  const needsFlowCount = useMemo(
    () =>
      products.filter((p) => !p.trashed_at && Boolean(p.hasPromptPack) && (p.sceneCount ?? 0) === 0)
        .length,
    [products],
  );

  const visibleProducts = useMemo(() => {
    if (statusFilter === "needs_flow") {
      return products.filter(
        (p) => !p.trashed_at && Boolean(p.hasPromptPack) && (p.sceneCount ?? 0) === 0,
      );
    }
    return products;
  }, [products, statusFilter]);

  const selectedProducts = useMemo(
    () => visibleProducts.filter((p) => selectedIds.includes(p.id)),
    [visibleProducts, selectedIds],
  );
  const unbuiltProducts = useMemo(
    () => visibleProducts.filter((p) => !p.trashed_at && !p.latestDraft),
    [visibleProducts],
  );
  const selectedCount = selectedProducts.length;
  const smartTargetIds = useMemo(
    () => (selectedCount > 0 ? selectedIds : unbuiltProducts.map((p) => p.id)),
    [selectedCount, selectedIds, unbuiltProducts],
  );
  const activeModeMeta =
    GENERATE_MODES.find((m) => m.kind === queueKind) ?? GENERATE_MODES[0];
  const allSelected = visibleProducts.length > 0 && selectedCount === visibleProducts.length;
  const partiallySelected = selectedCount > 0 && !allSelected;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(visibleProducts.map((p) => p.id));
    }
  };

  const handleToggleListed = async (product: ProductListItem, nextListed: boolean) => {
    const nextStatus = resolveListedToggleStatus({
      nextListed,
      hasApprovedDraft: Boolean(product.hasApprovedDraft || product.latestDraft?.review_status === "approved"),
    });
    setProducts((prev) =>
      prev.map((p) => (p.id === product.id ? { ...p, status: nextStatus } : p)),
    );
    try {
      await studioApi.bulkSetListed([product.id], nextListed);
      onToast({
        tone: "ok",
        title: nextListed
          ? `${formatItemNumber(product.item_number)} marked Listed`
          : `${formatItemNumber(product.item_number)} unmarked`,
      });
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not update listed status",
        detail: err instanceof Error ? err.message : undefined,
      });
      await loadProducts();
    }
  };

  const handleSaveCustomPrice = async (product: ProductListItem, price: string | null) => {
    try {
      await studioApi.updateProduct(product.id, { custom_listing_price: price });
      setProducts((prev) =>
        prev.map((p) => (p.id === product.id ? { ...p, custom_listing_price: price } : p)),
      );
      onToast({
        tone: "ok",
        title: price ? "Custom price saved" : "Reset to Auto price",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not update price",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveCost = async (product: ProductListItem, cost: string | null) => {
    try {
      await studioApi.updateProduct(product.id, { quotation_price: cost });
      setProducts((prev) =>
        prev.map((p) => (p.id === product.id ? { ...p, quotation_price: cost } : p)),
      );
      onToast({ tone: "ok", title: "Supplier cost updated" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not update cost",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleBulkApprove = async () => {
    if (selectedIds.length === 0) return;
    try {
      const res = await studioApi.bulkApproveDrafts(selectedIds);
      onToast({
        tone: "ok",
        title: `Approved ${res.approvedIds.length} draft(s)`,
        detail: res.skippedIds.length > 0 ? `${res.skippedIds.length} skipped (no draft).` : undefined,
      });
      setSelectedIds([]);
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Bulk approve failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveToDisk = async () => {
    if (selectedIds.length === 0) return;
    setSavingDisk(true);
    try {
      const res = await studioApi.saveExportToDisk({ productIds: selectedIds, format: "both" });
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
      setSavingDisk(false);
    }
  };

  const handleTrashBulk = async (ids: string[], trashed: boolean) => {
    try {
      await studioApi.bulkSetTrashed(ids, trashed);
      onToast({
        tone: "ok",
        title: trashed ? `Moved ${ids.length} to Trash` : `Restored ${ids.length} product(s)`,
      });
      setSelectedIds([]);
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Trash update failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleListedBulk = async (ids: string[], listed: boolean) => {
    try {
      await studioApi.bulkSetListed(ids, listed);
      onToast({
        tone: "ok",
        title: listed ? `Marked ${ids.length} as Listed` : `Marked ${ids.length} as Unlisted`,
      });
      setSelectedIds([]);
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Bulk listed update failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleQueueSelectedOrUnbuilt = async () => {
    if (!activeShop || smartTargetIds.length === 0) return;
    try {
      await studioApi.enqueueTasks({
        shopId: activeShop.id,
        productIds: smartTargetIds,
        kind: queueKind,
        payload:
          queueKind === "scene.flow"
            ? {
                engine: "google_flow",
                includeCopywriting: true,
                useAllInOnePrompt: true,
                flowConfig: DEFAULT_GOOGLE_FLOW_CONFIG,
              }
            : undefined,
      });
      onToast({
        tone: "ok",
        title: agentListening
          ? `Sent ${smartTargetIds.length} product(s) to live agent`
          : `Queued ${smartTargetIds.length} product(s)`,
        detail: agentListening
          ? "Your connected agent session is picking them up automatically."
          : "Your connected AI agent can pick them up via MCP or studio-cli.",
      });
      if (selectedCount > 0) setSelectedIds([]);
      setSplitMenuOpen(false);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not queue tasks",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleFillMissingScenes = async (product: ProductListItem) => {
    try {
      await studioApi.runFlowDirect({
        productIds: [product.id],
        shopId: activeShop?.id,
        onlyMissingSlots: true,
        flowConfig: DEFAULT_GOOGLE_FLOW_CONFIG as unknown as Record<string, unknown>,
      });
      onToast({
        tone: "ok",
        title: `Filling ${product.missingSceneCount ?? "missing"} scene(s) via Flow`,
        detail: `${formatItemNumber(product.item_number)} started in flow-runner.mjs.`,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not start Google Flow runner",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleCopyPrompt = async () => {
    if (selectedProducts.length === 0) return;
    const prompt = buildAgentCopyPrompt(selectedProducts, activeShop?.shop_name);
    try {
      await navigator.clipboard.writeText(prompt);
      onToast({ tone: "ok", title: "Agent prompt copied", detail: "Paste into Antigravity, Claude Code, Cursor, or Codex." });
    } catch {
      onToast({ tone: "error", title: "Clipboard blocked" });
    }
  };

  const handleExportZip = async () => {
    if (selectedIds.length === 0) return;
    setExporting(true);
    try {
      const rows = await studioApi.getExportListingData(selectedIds);
      const result = await buildListingExportZip(rows, {
        mode: rows.length === 1 ? "single" : "batch",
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
      onToast(listingExportToast(result, rows.length === 1 ? "single" : "batch"));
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

  const handleCopyToShop = async (targetShopId: string) => {
    if (selectedIds.length === 0) return;
    setCopyPending(true);
    try {
      for (const id of selectedIds) {
        await studioApi.cloneToShop(id, targetShopId);
      }
      setCopyModalOpen(false);
      setSelectedIds([]);
      onToast({ tone: "ok", title: `Copied ${selectedIds.length} product(s) to sibling shop` });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Copy to shop failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCopyPending(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmState || !activeShop) return;
    setConfirmPending(true);
    try {
      if (confirmState.mode === "trash") {
        await studioApi.bulkSetTrashed(confirmState.productIds, true);
        onToast({
          tone: "ok",
          title: `Moved ${confirmState.productIds.length} to Trash`,
        });
      } else if (confirmState.mode === "reset") {
        await studioApi.resetBuilt(
          activeShop.id,
          confirmState.productIds.length > 0 ? confirmState.productIds : undefined,
        );
        onToast({
          tone: "ok",
          title: "Reset built drafts & scenes",
          detail: "Products and raw supplier photos were preserved.",
        });
      } else {
        await studioApi.bulkDelete(confirmState.productIds);
        onToast({ tone: "ok", title: `Deleted ${confirmState.productIds.length} product(s) forever` });
      }
      setConfirmState(null);
      setSelectedIds([]);
      await loadProducts();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Action failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setConfirmPending(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-6 pb-28">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Step 2 · Catalog</p>
          <h1 className="font-display text-2xl font-bold text-ink">My Products</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenQueue}
            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full border border-hair bg-card px-3 text-xs font-semibold text-ink hover:border-line"
            title="Open agent task queue"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                agentListening ? "bg-live animate-pulse" : "bg-muted"
              }`}
              aria-hidden="true"
            />
            <ListChecks size={13} aria-hidden="true" />
            <span>Queue</span>
          </button>

          <div ref={splitMenuRef} className="relative inline-flex">
            <button
              type="button"
              data-testid="catalog-smart-generate-btn"
              disabled={smartTargetIds.length === 0}
              onClick={() => void handleQueueSelectedOrUnbuilt()}
              className="btn-secondary min-h-[38px] rounded-r-none border-r-0 px-3 text-xs disabled:opacity-50"
              title={
                selectedCount > 0
                  ? `Run ${activeModeMeta.label} on ${selectedCount} selected product(s)`
                  : smartTargetIds.length > 0
                    ? `Run ${activeModeMeta.label} on ${smartTargetIds.length} unbuilt product(s)`
                    : "All visible products already have copy — select rows to re-run"
              }
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>
                {activeModeMeta.shortLabel} ({smartTargetIds.length})
              </span>
            </button>
            <button
              type="button"
              data-testid="catalog-smart-menu-btn"
              aria-label="Generate mode and photo pack tools"
              aria-haspopup="menu"
              aria-expanded={splitMenuOpen}
              onClick={() => setSplitMenuOpen((o) => !o)}
              className="btn-secondary min-h-[38px] rounded-l-none px-2 text-xs"
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>

            {splitMenuOpen && (
              <div
                role="menu"
                data-testid="catalog-smart-popover"
                className="absolute right-0 top-full z-40 mt-2 w-64 rounded-card border-2 border-line bg-card p-1.5 shadow-hard-md"
              >
                <div className="mono-head px-2.5 pb-1 pt-1.5 text-[10px] text-muted">
                  Choose Generate Mode
                </div>
                {GENERATE_MODES.map((mode) => {
                  const active = queueKind === mode.kind;
                  return (
                    <button
                      key={mode.kind}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        setQueueKind(mode.kind);
                        setSplitMenuOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-control px-2.5 py-2 text-left text-xs transition ${
                        active ? "bg-accent-soft text-ink" : "text-ink hover:bg-bg-2"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block font-bold">{mode.label}</span>
                        <span className="block text-[11px] text-muted">{mode.hint}</span>
                      </span>
                      {active && <Check size={14} className="mt-0.5 shrink-0 text-accent-text" />}
                    </button>
                  );
                })}

                <div className="my-1.5 border-t border-hair" />
                <div className="mono-head px-2.5 pb-1 pt-0.5 text-[10px] text-muted">
                  Photo Pack Tools
                </div>
                <button
                  type="button"
                  role="menuitem"
                  disabled={selectedCount === 0 || exporting}
                  onClick={() => {
                    setSplitMenuOpen(false);
                    void handleExportZip();
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-ink hover:bg-bg-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2">
                    <Download size={13} aria-hidden="true" />
                    <span>Flow ZIP ({selectedCount})</span>
                  </span>
                  {selectedCount === 0 && (
                    <span className="text-[10px] font-normal text-muted">Select rows</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSplitMenuOpen(false);
                    setBatchUploadOpen(true);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-ink hover:bg-bg-2"
                >
                  <Upload size={13} aria-hidden="true" />
                  <span>Upload Scenes</span>
                </button>
              </div>
            )}
          </div>

          <Link to="/harvest" className="btn-primary min-h-[38px] text-xs">
            + Add Products
          </Link>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter products by status" className="flex flex-wrap gap-1.5">
          {FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(opt.key)}
                className={`min-h-[36px] cursor-pointer rounded-full border-2 px-3 text-xs font-bold transition ${
                  active
                    ? "border-line bg-accent text-accent-on shadow-hard-xs"
                    : "border-hair bg-card text-muted hover:border-line hover:text-ink"
                }`}
              >
                {opt.label} ({opt.countKey ? counts[opt.countKey] ?? 0 : needsFlowCount})
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search #NNN or title…"
            className="input min-h-[38px] pl-9 text-xs"
          />
        </div>
      </div>

      <div
        data-testid="catalog-oneshot-toolbar"
        className="flex flex-wrap items-center gap-2 rounded-control border border-hair bg-bg-2 px-3 py-2"
      >
        <button
          type="button"
          role="checkbox"
          data-testid="catalog-select-all-btn"
          aria-checked={allSelected ? true : partiallySelected ? "mixed" : false}
          aria-label="Select all products"
          disabled={visibleProducts.length === 0}
          onClick={toggleSelectAll}
          className="inline-flex min-h-[34px] cursor-pointer items-center gap-2 rounded-control border border-hair bg-card px-3 text-xs font-bold text-ink hover:border-line disabled:opacity-50"
        >
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm border border-line bg-bg">
            {allSelected ? (
              <Check size={11} aria-hidden="true" />
            ) : partiallySelected ? (
              <Minus size={11} aria-hidden="true" />
            ) : null}
          </span>
          <span>
            {allSelected
              ? `Deselect all (${selectedCount})`
              : `Select all (${visibleProducts.length})`}
          </span>
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          <span>Loading products…</span>
        </div>
      ) : visibleProducts.length === 0 ? (
        <div className="card space-y-3 p-10 text-center">
          <CheckSquare size={26} className="mx-auto text-muted" aria-hidden="true" />
          <h2 className="font-display text-lg font-bold text-ink">
            {statusFilter === "trashed"
              ? "Trash is empty"
              : statusFilter === "needs_flow"
                ? "No listings waiting for Flow images"
                : "No products here yet"}
          </h2>
          <p className="text-sm text-muted">
            {statusFilter === "trashed"
              ? "Trashed items appear here before you delete them permanently."
              : statusFilter === "needs_flow"
                ? "Products with a saved prompt pack and 0 scenes appear here."
                : "Drop supplier photos in Add Products or clip straight from the Chrome extension."}
          </p>
          {statusFilter !== "trashed" && statusFilter !== "needs_flow" && (
            <div>
              <Link to="/harvest" className="btn-primary text-xs">
                Add your first product
              </Link>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visibleProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              shop={activeShop}
              selected={selectedIds.includes(product.id)}
              onToggleSelect={toggleSelect}
              onToggleListed={(p, listed) => void handleToggleListed(p, listed)}
              onSaveCustomPrice={handleSaveCustomPrice}
              onSaveCost={handleSaveCost}
              onViewDetails={(p) => setDetailsProductId(p.id)}
              onFillMissingScenes={(p) => void handleFillMissingScenes(p)}
              onTrash={(p) => setConfirmState({ mode: "trash", productIds: [p.id] })}
              onRestore={(p) => void handleTrashBulk([p.id], false)}
              onDeleteForever={(p) => setConfirmState({ mode: "delete-forever", productIds: [p.id] })}
            />
          ))}
        </div>
      )}

      {selectedCount > 0 && (
        <div
          data-testid="catalog-floating-bulk-bar"
          className="sticky bottom-4 z-30 flex w-full flex-wrap items-center justify-between gap-2 rounded-card border-2 border-line bg-card px-3 py-2.5 shadow-hard-sm"
        >
          <div className="flex items-center gap-2">
            <span className="chip border-line bg-accent text-accent-on">
              {selectedCount} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              aria-label="Clear selection"
              className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 rounded-control px-2 text-xs font-semibold text-muted hover:bg-bg-2 hover:text-ink"
            >
              <X size={13} aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>

          {statusFilter === "trashed" ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleTrashBulk(selectedIds, false)}
                className="btn-secondary min-h-[34px] px-3 text-xs"
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>Restore</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmState({ mode: "delete-forever", productIds: selectedIds })}
                className="btn min-h-[34px] border-danger-fg bg-danger-bg px-3 text-xs text-danger-fg"
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Delete forever</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportZip()}
                className="btn-primary min-h-[34px] px-3 text-xs"
              >
                {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                <span>Export (.zip)</span>
              </button>
              {shops.length > 1 && (
                <button
                  type="button"
                  onClick={() => setCopyModalOpen(true)}
                  className="btn-secondary min-h-[34px] px-2.5 text-xs"
                >
                  Copy to Shop…
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleListedBulk(selectedIds, true)}
                className="btn-secondary min-h-[34px] px-2.5 text-xs"
              >
                Mark Listed
              </button>
              <button
                type="button"
                onClick={() => void handleListedBulk(selectedIds, false)}
                className="btn-secondary min-h-[34px] px-2.5 text-xs"
              >
                Mark Unlisted
              </button>
              <button
                type="button"
                onClick={() => setConfirmState({ mode: "trash", productIds: selectedIds })}
                className="btn min-h-[34px] border-danger-fg bg-danger-bg px-2.5 text-xs text-danger-fg"
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Trash ({selectedCount})</span>
              </button>

              <div ref={bulkMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="catalog-bulk-more-btn"
                  aria-label="More bulk actions"
                  aria-haspopup="menu"
                  aria-expanded={bulkMenuOpen}
                  onClick={() => setBulkMenuOpen((o) => !o)}
                  className="btn-secondary min-h-[34px] px-2 text-xs"
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </button>

                {bulkMenuOpen && (
                  <div
                    role="menu"
                    data-testid="catalog-bulk-more-menu"
                    className="absolute bottom-full right-0 z-40 mb-2 w-52 rounded-card border-2 border-line bg-card p-1.5 shadow-hard-md"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBulkMenuOpen(false);
                        void handleBulkApprove();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-ink hover:bg-bg-2"
                    >
                      <CheckSquare size={13} aria-hidden="true" />
                      <span>Approve Drafts</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBulkMenuOpen(false);
                        void handleCopyPrompt();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-ink hover:bg-bg-2"
                    >
                      <Copy size={13} aria-hidden="true" />
                      <span>Copy Agent Prompt</span>
                    </button>
                    {exportDir && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={savingDisk}
                        onClick={() => {
                          setBulkMenuOpen(false);
                          void handleSaveToDisk();
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-ink hover:bg-bg-2 disabled:opacity-50"
                      >
                        {savingDisk ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <FolderOutput size={13} aria-hidden="true" />
                        )}
                        <span>Save to Disk</span>
                      </button>
                    )}
                    <div className="my-1 border-t border-hair" />
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="catalog-reset-built-btn"
                      onClick={() => {
                        setBulkMenuOpen(false);
                        setConfirmState({ mode: "reset", productIds: selectedIds });
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-control px-2.5 py-2 text-left text-xs font-semibold text-danger-fg hover:bg-danger-bg"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Reset Built</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <BatchSceneUploadModal
        open={batchUploadOpen}
        products={products}
        onClose={() => setBatchUploadOpen(false)}
        onUploaded={loadProducts}
        onToast={onToast}
      />

      <ScrapedDetailsModal
        open={detailsProductId !== null}
        productId={detailsProductId}
        onClose={() => setDetailsProductId(null)}
      />

      <CopyToShopModal
        open={copyModalOpen}
        onClose={() => setCopyModalOpen(false)}
        shops={shops}
        activeShopId={activeShop?.id ?? null}
        productLabel={`${selectedCount} selected product${selectedCount === 1 ? "" : "s"}`}
        pending={copyPending}
        onConfirm={handleCopyToShop}
      />

      <ConfirmDialog
        open={confirmState !== null}
        title={
          confirmState?.mode === "trash"
            ? `Move ${confirmState.productIds.length} product${confirmState.productIds.length === 1 ? "" : "s"} to Trash?`
            : confirmState?.mode === "reset"
              ? "Reset built drafts & scenes?"
              : "Delete products forever?"
        }
        description={
          confirmState?.mode === "trash"
            ? "You can restore trashed products anytime from the Trash tab before permanently deleting them."
            : confirmState?.mode === "reset"
              ? "Drafts, generated scenes, prompt packs, and queued tasks will be cleared for this shop. Raw supplier photos stay safe."
              : `This permanently removes ${confirmState?.productIds.length ?? 0} product(s) and all local images from disk.`
        }
        confirmLabel={
          confirmState?.mode === "trash"
            ? "Move to Trash"
            : confirmState?.mode === "reset"
              ? "Reset Built"
              : "Delete forever"
        }
        tone="danger"
        pending={confirmPending}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
