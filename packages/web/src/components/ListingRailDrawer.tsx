import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, CheckSquare, Loader2, X } from "lucide-react";
import { formatItemNumber } from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import type { ProductListItem } from "../lib/types";

export interface ListingRailDrawerProps {
  open: boolean;
  products: ProductListItem[];
  activeProductId: string;
  onClose: () => void;
  onProductsChanged: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

type RailFilter = "all" | "needs_review" | "approved" | "no_copy";

export function ListingRailDrawer({
  open,
  products,
  activeProductId,
  onClose,
  onProductsChanged,
  onToast,
}: ListingRailDrawerProps) {
  const [filter, setFilter] = useState<RailFilter>("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const filtered = products.filter((p) => {
    if (filter === "all") return true;
    if (filter === "approved") {
      return Boolean(p.hasApprovedDraft || p.latestDraft?.review_status === "approved");
    }
    if (filter === "needs_review") {
      return Boolean(p.latestDraft && p.latestDraft.review_status !== "approved");
    }
    return !p.latestDraft;
  });

  const toggle = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulkApprove = async () => {
    if (selectedIds.length === 0) return;
    setApproving(true);
    try {
      const res = await studioApi.bulkApproveDrafts(selectedIds);
      onToast({
        tone: "ok",
        title: `Approved ${res.approvedIds.length} draft(s)`,
        detail: res.skippedIds.length > 0 ? `${res.skippedIds.length} skipped (no draft).` : undefined,
      });
      setSelectedIds([]);
      await onProductsChanged();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Batch approve failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex bg-ink/40 backdrop-blur-sm" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Listings drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-sm flex-col border-r-2 border-line bg-card shadow-hard-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-hair bg-bg-2 px-4 py-3">
          <h2 className="font-display text-sm font-bold text-ink">
            Listings ({products.length})
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close listings drawer"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink"
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex flex-wrap gap-1 border-b border-hair px-3 py-2">
          {(
            [
              { id: "all", label: "All" },
              { id: "needs_review", label: "Review" },
              { id: "approved", label: "Approved" },
              { id: "no_copy", label: "No Copy" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                filter === f.id
                  ? "border-line bg-accent text-accent-on"
                  : "border-hair bg-bg text-muted hover:text-ink"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-hair bg-accent-soft px-3 py-2 text-xs">
            <span className="font-bold text-accent-text">{selectedIds.length} selected</span>
            <button
              type="button"
              disabled={approving}
              onClick={() => void handleBulkApprove()}
              className="btn-primary min-h-[28px] px-2.5 text-[11px]"
            >
              {approving ? <Loader2 size={12} className="animate-spin" /> : <CheckSquare size={12} />}
              <span>Approve Drafts</span>
            </button>
          </div>
        )}

        <div className="flex-1 divide-y divide-hair overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted">No listings match this filter.</p>
          ) : (
            filtered.map((item) => {
              const active = item.id === activeProductId;
              const approved = Boolean(
                item.hasApprovedDraft || item.latestDraft?.review_status === "approved",
              );
              const selected = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className={`flex items-center gap-2.5 px-3 py-2.5 ${
                    active ? "bg-accent-soft/50" : "hover:bg-bg/60"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Select ${formatItemNumber(item.item_number)}`}
                    onClick={() => toggle(item.id)}
                    className={`inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border border-line ${
                      selected ? "bg-accent text-accent-on" : "bg-card"
                    }`}
                  >
                    {selected && <Check size={12} />}
                  </button>
                  <Link
                    to={`/studio/${item.id}`}
                    onClick={onClose}
                    className="flex min-w-0 flex-1 items-center gap-2.5"
                  >
                    <img
                      src={item.thumbnailUrl || "/placeholder.svg"}
                      alt={item.title}
                      className="h-10 w-10 shrink-0 rounded border border-line bg-bg-2 object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] font-bold text-accent-text">
                          {formatItemNumber(item.item_number)}
                        </span>
                        <span
                          className={`rounded-full border px-1.5 font-mono text-[9px] font-bold ${
                            approved
                              ? "border-line bg-ok-bg text-ok-fg"
                              : item.latestDraft
                                ? "border-line bg-info-bg text-info-fg"
                                : "border-hair bg-bg-2 text-muted"
                          }`}
                        >
                          {approved
                            ? "Approved"
                            : item.latestDraft
                              ? `v${item.latestDraft.version} Review`
                              : "No Copy"}
                        </span>
                      </div>
                      <div className="truncate text-xs font-semibold text-ink">
                        {item.latestDraft?.title || item.title}
                      </div>
                    </div>
                  </Link>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
