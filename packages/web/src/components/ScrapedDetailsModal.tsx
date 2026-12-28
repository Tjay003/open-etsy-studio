import { useEffect, useState } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import { formatItemNumber } from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { resolveAssetUrl, type ProductDetailResponse } from "../lib/types";

export interface ScrapedDetailsModalProps {
  open: boolean;
  productId: string | null;
  onClose: () => void;
}

export function ScrapedDetailsModal({ open, productId, onClose }: ScrapedDetailsModalProps) {
  const [detail, setDetail] = useState<ProductDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"main" | "variation" | "description">("main");

  useEffect(() => {
    if (!open || !productId) return;
    let active = true;
    setLoading(true);
    setError(null);
    studioApi
      .getProduct(productId)
      .then((res) => {
        if (!active) return;
        setDetail(res);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Could not load supplier details.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, productId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !productId) return null;

  const images = detail?.images ?? [];
  const mainImgs = images.filter((i) => i.role === "main");
  const varImgs = images.filter((i) => i.role === "variation");
  const descImgs = images.filter((i) => i.role === "description");
  const visibleImgs = tab === "main" ? mainImgs : tab === "variation" ? varImgs : descImgs;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Raw supplier details"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-3">
          <div className="min-w-0">
            <span className="mono-head">Supplier Evidence</span>
            <h2 className="truncate font-display text-base font-bold text-ink">
              {detail
                ? `${formatItemNumber(detail.product.item_number)} ${detail.product.title}`
                : "Loading…"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink"
          >
            <X size={15} />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-muted">
              <Loader2 size={16} className="animate-spin" />
              <span>Loading raw supplier data…</span>
            </div>
          ) : error ? (
            <div className="rounded-control border border-danger-fg bg-danger-bg p-3 text-danger-fg">
              {error}
            </div>
          ) : detail ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-control border border-hair bg-bg p-3">
                  <div className="mono-head mb-1">Supplier Cost</div>
                  <div className="font-mono text-sm font-bold text-ink">
                    {detail.product.quotation_price || detail.product.aliexpress_price || "—"}
                  </div>
                </div>
                <div className="rounded-control border border-hair bg-bg p-3">
                  <div className="mono-head mb-1">Source Link</div>
                  {detail.product.source_url ? (
                    <a
                      href={detail.product.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center gap-1 truncate font-semibold text-accent-text hover:underline"
                    >
                      <span className="truncate">{detail.product.source_url}</span>
                      <ExternalLink size={12} className="shrink-0" />
                    </a>
                  ) : (
                    <span className="text-muted">Manual upload (no URL)</span>
                  )}
                </div>
              </div>

              {detail.product.notes && (
                <div className="rounded-control border border-hair bg-bg p-3">
                  <div className="mono-head mb-1">Notes &amp; Specs</div>
                  <p className="whitespace-pre-wrap text-ink">{detail.product.notes}</p>
                </div>
              )}

              {detail.product.description_text && (
                <div className="rounded-control border border-hair bg-bg p-3">
                  <div className="mono-head mb-1">Raw Supplier Description</div>
                  <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-muted">
                    {detail.product.description_text}
                  </p>
                </div>
              )}

              <div className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: "main", label: `Main (${mainImgs.length})` },
                      { key: "variation", label: `Variations (${varImgs.length})` },
                      { key: "description", label: `Description (${descImgs.length})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setTab(item.key)}
                      className={`cursor-pointer rounded-control border px-3 py-1.5 text-xs font-bold ${
                        tab === item.key
                          ? "border-line bg-accent text-accent-on"
                          : "border-hair bg-bg-2 text-muted hover:text-ink"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {visibleImgs.length === 0 ? (
                  <p className="rounded-control border border-hair bg-bg p-4 text-center text-muted">
                    No {tab} images saved.
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
                    {visibleImgs.map((img) => (
                      <div
                        key={img.id}
                        className="overflow-hidden rounded-control border border-hair bg-bg"
                      >
                        <img
                          src={resolveAssetUrl(img)}
                          alt={img.variation_name || img.role}
                          className="aspect-square w-full object-cover"
                        />
                        {img.variation_name && (
                          <div className="truncate px-1.5 py-1 font-mono text-[10px] text-muted">
                            {img.variation_name}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
