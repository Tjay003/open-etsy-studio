import { useState } from "react";
import { Copy, Loader2, X } from "lucide-react";
import type { ShopRecord } from "../lib/types";

export interface CopyToShopModalProps {
  open: boolean;
  onClose: () => void;
  shops: ShopRecord[];
  activeShopId: string | null;
  productLabel: string;
  pending?: boolean;
  onConfirm: (targetShopId: string) => Promise<void> | void;
}

export function CopyToShopModal({
  open,
  onClose,
  shops,
  activeShopId,
  productLabel,
  pending = false,
  onConfirm,
}: CopyToShopModalProps) {
  const candidates = shops.filter((s) => s.id !== activeShopId);
  const [targetShopId, setTargetShopId] = useState<string>(candidates[0]?.id ?? "");

  if (!open) return null;

  const selectedId = candidates.some((c) => c.id === targetShopId)
    ? targetShopId
    : (candidates[0]?.id ?? "");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Copy to shop"
      onClick={() => !pending && onClose()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-card border-2 border-line bg-card text-ink shadow-hard-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Copy size={16} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-ink">Copy to Shop</h2>
          </div>
          <button
            type="button"
            disabled={pending}
            onClick={onClose}
            aria-label="Close copy to shop modal"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-sm text-muted">
            Duplicate <span className="font-semibold text-ink">{productLabel}</span> and its raw
            supplier photos into another shop so you can write a fresh angle with zero title/tag
            overlap.
          </p>

          {candidates.length === 0 ? (
            <div className="rounded-control border border-hair bg-warn-bg p-3 text-xs font-semibold text-warn-fg">
              Add a second shop under Shop Rules first to copy listings across shops.
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="copy-target-shop" className="label">
                Destination shop
              </label>
              <select
                id="copy-target-shop"
                value={selectedId}
                onChange={(e) => setTargetShopId(e.target.value)}
                className="input"
              >
                {candidates.map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.shop_name}
                    {shop.niche ? ` — ${shop.niche}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={pending}
              onClick={onClose}
              className="btn-secondary min-h-[38px] text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={pending || !selectedId}
              onClick={() => void onConfirm(selectedId)}
              className="btn-primary min-h-[38px] text-xs"
            >
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
              <span>Copy Listing</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
