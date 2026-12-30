import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  ExternalLink,
  Eye,
  Image as ImageIcon,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  formatAutoPriceBadge,
  formatItemNumber,
  formatSellPriceDisplay,
  isProductListed,
  resolveListingPrice,
} from "@open-etsy-studio/core/browser";
import type { ProductListItem, ShopRecord } from "../lib/types";

export interface ProductCardProps {
  product: ProductListItem;
  shop: ShopRecord | null;
  selected: boolean;
  onToggleSelect: (productId: string) => void;
  onToggleListed: (product: ProductListItem, nextListed: boolean) => void;
  onSaveCustomPrice: (product: ProductListItem, price: string | null) => Promise<void>;
  onSaveCost?: (product: ProductListItem, cost: string | null) => Promise<void>;
  onViewDetails?: (product: ProductListItem) => void;
  onFillMissingScenes?: (product: ProductListItem) => void;
  onTrash: (product: ProductListItem) => void;
  onRestore: (product: ProductListItem) => void;
  onDeleteForever: (product: ProductListItem) => void;
}

export function ProductCard({
  product,
  shop,
  selected,
  onToggleSelect,
  onToggleListed,
  onSaveCustomPrice,
  onSaveCost,
  onViewDetails,
  onFillMissingScenes,
  onTrash,
  onRestore,
  onDeleteForever,
}: ProductCardProps) {
  const [editingPrice, setEditingPrice] = useState(false);
  const [priceDraft, setPriceDraft] = useState(product.custom_listing_price ?? "");
  const [savingPrice, setSavingPrice] = useState(false);
  const [editingCost, setEditingCost] = useState(false);
  const [costDraft, setCostDraft] = useState(product.quotation_price ?? product.aliexpress_price ?? "");
  const [savingCost, setSavingCost] = useState(false);

  const isTrashed = Boolean(product.trashed_at);
  const listed = isProductListed(product.status);
  const resolvedPrice = resolveListingPrice({
    quotationPrice: product.quotation_price ?? product.aliexpress_price,
    customListingPrice: product.custom_listing_price,
    markupMultiplier: shop?.pricing_markup_multiplier,
    rounding: shop?.pricing_rounding,
  });

  const displayTitle = product.latestDraft?.title || product.title;
  const sceneCount = product.sceneCount ?? 0;
  const expectedSceneCount = product.expectedSceneCount ?? 0;
  const missingSceneCount = product.missingSceneCount ?? 0;
  const photoCount = product.imageCounts?.total ?? 0;

  const statusChip = isTrashed
    ? { label: "Trashed", className: "bg-danger-bg text-danger-fg" }
    : listed
      ? { label: "Listed", className: "bg-ok-bg text-ok-fg" }
      : product.status === "approved" || product.hasApprovedDraft
        ? { label: "Approved", className: "bg-info-bg text-info-fg" }
        : product.latestDraft
          ? { label: "Draft Ready", className: "bg-warn-bg text-warn-fg" }
          : { label: "Needs Copy", className: "bg-bg-2 text-muted" };

  const commitPrice = async (next: string | null) => {
    setSavingPrice(true);
    try {
      await onSaveCustomPrice(product, next);
      setEditingPrice(false);
    } finally {
      setSavingPrice(false);
    }
  };

  const commitCost = async (next: string | null) => {
    if (!onSaveCost) return;
    setSavingCost(true);
    try {
      await onSaveCost(product, next);
      setEditingCost(false);
    } finally {
      setSavingCost(false);
    }
  };

  return (
    <article
      data-testid="catalog-product-card"
      data-product-id={product.id}
      className={`group flex flex-col gap-3 rounded-card border-2 bg-card p-3 transition ${
        selected ? "border-accent bg-accent-soft/30 shadow-hard-accent" : "border-hair shadow-hard-xs hover:border-line"
      }`}
    >
      <div className="flex items-start gap-3">
        <label className="mt-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border-2 border-line bg-card">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelect(product.id)}
            aria-label={`Select ${formatItemNumber(product.item_number)} ${displayTitle}`}
            className="sr-only"
          />
          {selected && <Check size={14} className="text-accent-text" aria-hidden="true" />}
        </label>

        <Link
          to={`/studio/${product.id}`}
          className="relative h-20 w-20 shrink-0 overflow-hidden rounded-control border border-line bg-bg-2"
        >
          <img
            src={product.thumbnailUrl || "/placeholder.svg"}
            alt={displayTitle}
            className="h-full w-full object-cover"
            loading="lazy"
          />
          <span className="absolute left-1 top-1 rounded-full border border-ink bg-card px-1.5 font-mono text-[10px] font-bold text-ink">
            {formatItemNumber(product.item_number)}
          </span>
        </Link>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`chip border-line ${statusChip.className}`}>{statusChip.label}</span>
            {listed && <span className="sr-only">LISTED</span>}
            {typeof product.latestDraft?.quality_score === "number" && (
              <span className="chip border-hair bg-bg-2 text-ink">
                SEO {product.latestDraft.quality_score}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                expectedSceneCount > 0 && missingSceneCount > 0
                  ? "font-bold text-warn-fg"
                  : "text-muted"
              }`}
            >
              <ImageIcon size={12} aria-hidden="true" />
              {expectedSceneCount > 0
                ? `${sceneCount}/${expectedSceneCount} scenes`
                : `${sceneCount} scenes`}{" "}
              · {photoCount} raw
            </span>
            {!isTrashed && missingSceneCount > 0 && onFillMissingScenes && (
              <button
                type="button"
                onClick={() => onFillMissingScenes(product)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#B45309]/60 bg-warn-bg px-2 py-0.5 font-mono text-[10px] font-bold text-warn-fg hover:opacity-90"
              >
                <Sparkles size={10} aria-hidden="true" />
                <span>Fill {missingSceneCount} missing</span>
              </button>
            )}
          </div>

          {onViewDetails && (
            <button
              type="button"
              onClick={() => onViewDetails(product)}
              title="Inspect raw supplier details"
              aria-label={`Inspect supplier details for ${formatItemNumber(product.item_number)}`}
              className="inline-flex min-h-[30px] cursor-pointer items-center justify-center rounded-control border border-hair bg-card px-2 text-muted hover:border-line hover:text-ink"
            >
              <Eye size={12} aria-hidden="true" />
            </button>
          )}

          <Link
            to={`/studio/${product.id}`}
            className="line-clamp-2 font-display text-sm font-bold leading-snug text-ink hover:text-accent-text"
          >
            {displayTitle}
          </Link>

          {product.siblingShopNames && product.siblingShopNames.length > 0 && (
            <p className="text-[11px] text-muted">
              Also in: <span className="font-semibold text-ink">{product.siblingShopNames.join(", ")}</span>
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair pt-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {editingCost ? (
            <div className="flex items-center gap-1">
              <span className="font-mono text-muted">Cost:</span>
              <input
                type="text"
                value={costDraft}
                onChange={(e) => setCostDraft(e.target.value)}
                placeholder="12.50"
                disabled={savingCost}
                className="h-7 w-16 rounded-sm border border-line bg-card px-1.5 font-mono text-xs text-ink"
              />
              <button
                type="button"
                disabled={savingCost}
                onClick={() => void commitCost(costDraft.trim() || null)}
                className="cursor-pointer rounded-sm border border-line bg-accent px-1.5 py-0.5 text-[10px] font-bold text-accent-on"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingCost(false)}
                className="cursor-pointer px-1 text-[10px] text-muted hover:text-ink"
              >
                ×
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCostDraft(product.quotation_price ?? product.aliexpress_price ?? "");
                setEditingCost(true);
              }}
              className="cursor-pointer font-mono text-muted hover:text-accent-text hover:underline"
              title="Click to edit supplier cost"
            >
              Cost:{" "}
              <strong className="text-ink">
                {product.quotation_price || product.aliexpress_price || "—"}
              </strong>
            </button>
          )}
          <span aria-hidden="true" className="text-muted">
            →
          </span>
          {editingPrice ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={priceDraft}
                onChange={(e) => setPriceDraft(e.target.value)}
                placeholder="e.g. 29.99"
                disabled={savingPrice}
                className="h-7 w-20 rounded-sm border border-line bg-card px-1.5 font-mono text-xs text-ink"
              />
              <button
                type="button"
                disabled={savingPrice}
                onClick={() => void commitPrice(priceDraft.trim() || null)}
                className="rounded-sm border border-line bg-accent px-2 py-0.5 text-[11px] font-bold text-accent-on cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                disabled={savingPrice}
                onClick={() => {
                  setPriceDraft(product.custom_listing_price ?? "");
                  setEditingPrice(false);
                }}
                className="px-1 text-[11px] text-muted hover:text-ink cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPriceDraft(product.custom_listing_price ?? resolvedPrice?.formatted ?? "");
                  setEditingPrice(true);
                }}
                className="cursor-pointer font-mono font-bold text-ink underline-offset-2 hover:text-accent-text hover:underline"
              >
                {resolvedPrice ? formatSellPriceDisplay(resolvedPrice.formatted) : "Set price"}
              </button>
              {resolvedPrice && (
                <span
                  className={`rounded-full border border-hair px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    resolvedPrice.source === "custom"
                      ? "bg-info-bg text-info-fg"
                      : "bg-bg-2 text-muted"
                  }`}
                >
                  {resolvedPrice.source === "custom"
                    ? "Custom"
                    : formatAutoPriceBadge(shop?.pricing_markup_multiplier)}
                </span>
              )}
              {product.custom_listing_price && (
                <button
                  type="button"
                  onClick={() => void commitPrice(null)}
                  className="cursor-pointer text-[10px] font-semibold text-muted underline hover:text-ink"
                >
                  Reset
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isTrashed && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-hair bg-bg px-2 py-1 text-[11px] font-semibold text-ink hover:border-line">
              <input
                type="checkbox"
                checked={listed}
                onChange={(e) => onToggleListed(product, e.target.checked)}
                className="h-3.5 w-3.5 accent-accent"
              />
              <span>Posted on Etsy</span>
            </label>
          )}

          {onViewDetails && (
            <button
              type="button"
              onClick={() => onViewDetails(product)}
              title="Inspect raw supplier details"
              aria-label={`Inspect supplier details for ${formatItemNumber(product.item_number)}`}
              className="inline-flex min-h-[30px] cursor-pointer items-center justify-center rounded-control border border-hair bg-card px-2 text-muted hover:border-line hover:text-ink"
            >
              <Eye size={12} aria-hidden="true" />
            </button>
          )}

          <Link
            to={`/studio/${product.id}`}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-control border border-line bg-card px-2.5 text-xs font-bold text-ink hover:bg-bg-2"
          >
            <span>Open</span>
            <ExternalLink size={12} aria-hidden="true" />
          </Link>

          {isTrashed ? (
            <>
              <button
                type="button"
                onClick={() => onRestore(product)}
                className="inline-flex min-h-[30px] cursor-pointer items-center gap-1 rounded-control border border-line bg-ok-bg px-2 text-[11px] font-bold text-ok-fg"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>Restore</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteForever(product)}
                aria-label="Delete forever"
                className="inline-flex min-h-[30px] cursor-pointer items-center justify-center rounded-control border border-danger-fg bg-danger-bg px-2 text-danger-fg"
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onTrash(product)}
              aria-label={`Move ${formatItemNumber(product.item_number)} to trash`}
              title="Move to trash"
              className="inline-flex min-h-[30px] cursor-pointer items-center justify-center rounded-control border border-hair bg-card px-2 text-muted hover:border-danger-fg hover:bg-danger-bg hover:text-danger-fg"
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
