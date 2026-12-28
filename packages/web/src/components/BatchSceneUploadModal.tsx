import { useState } from "react";
import { Check, Loader2, Upload, X } from "lucide-react";
import { formatItemNumber } from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import type { ProductListItem } from "../lib/types";
import { uploadFilesOneByOne } from "../lib/upload";

export interface BatchSceneUploadModalProps {
  open: boolean;
  products: ProductListItem[];
  onClose: () => void;
  onUploaded: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

export function BatchSceneUploadModal({
  open,
  products,
  onClose,
  onUploaded,
  onToast,
}: BatchSceneUploadModalProps) {
  const [filterMode, setFilterMode] = useState<"needs" | "all">("needs");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [doneIds, setDoneIds] = useState<Record<string, number>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);

  if (!open) return null;

  const visibleProducts =
    filterMode === "needs"
      ? products.filter((p) => (p.sceneCount ?? 0) === 0 && !p.trashed_at)
      : products.filter((p) => !p.trashed_at);

  const handleUploadForProduct = async (product: ProductListItem, fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;
    setBusyId(product.id);
    try {
      let okCount = 0;
      await uploadFilesOneByOne(
        files,
        async (file) => {
          const uploaded = await studioApi.uploadSceneFiles(product.id, [file]);
          okCount += uploaded.length;
          return uploaded;
        },
        { concurrency: 2 },
      );
      setDoneIds((prev) => ({ ...prev, [product.id]: (prev[product.id] ?? 0) + okCount }));
      onToast({
        tone: "ok",
        title: `Scrubbed & saved ${okCount} scene(s) to ${formatItemNumber(product.item_number)}`,
      });
      await onUploaded();
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: `Upload failed for ${formatItemNumber(product.item_number)}`,
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Batch upload clean scenes"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-3">
          <div>
            <h2 className="font-display text-base font-bold text-ink">Batch Upload Scenes</h2>
            <p className="text-xs text-muted">
              Drop generated Flow/Gemini images onto any row — EXIF/C2PA is stripped automatically.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilterMode("needs")}
              className={`cursor-pointer rounded-control border px-2.5 py-1 text-xs font-bold ${
                filterMode === "needs"
                  ? "border-line bg-accent text-accent-on"
                  : "border-hair bg-card text-muted"
              }`}
            >
              Needs Scenes
            </button>
            <button
              type="button"
              onClick={() => setFilterMode("all")}
              className={`cursor-pointer rounded-control border px-2.5 py-1 text-xs font-bold ${
                filterMode === "all"
                  ? "border-line bg-accent text-accent-on"
                  : "border-hair bg-card text-muted"
              }`}
            >
              All Active
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="divide-y divide-hair overflow-y-auto p-3">
          {visibleProducts.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted">
              {filterMode === "needs"
                ? "Every active listing already has scenes!"
                : "No active listings found."}
            </div>
          ) : (
            visibleProducts.map((p) => {
              const isBusy = busyId === p.id;
              const isDrag = draggingId === p.id;
              const addedCount = doneIds[p.id] ?? 0;
              return (
                <div
                  key={p.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDraggingId(p.id);
                  }}
                  onDragLeave={() => setDraggingId((cur) => (cur === p.id ? null : cur))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDraggingId(null);
                    void handleUploadForProduct(p, e.dataTransfer.files);
                  }}
                  className={`flex flex-wrap items-center gap-3 rounded-control p-3 transition ${
                    isDrag ? "bg-accent-soft ring-2 ring-accent" : "hover:bg-bg/60"
                  }`}
                >
                  <img
                    src={p.thumbnailUrl || "/placeholder.svg"}
                    alt={p.title}
                    className="h-12 w-12 shrink-0 rounded border border-line bg-bg-2 object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-accent-text">
                        {formatItemNumber(p.item_number)}
                      </span>
                      <span className="truncate text-xs font-bold text-ink">
                        {p.latestDraft?.title || p.title}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-muted">
                      {p.sceneCount ?? 0} scene(s) saved
                      {addedCount > 0 && (
                        <span className="ml-2 inline-flex items-center gap-1 font-bold text-ok-fg">
                          <Check size={11} /> +{addedCount} uploaded
                        </span>
                      )}
                    </div>
                  </div>
                  <label className="btn-secondary min-h-[34px] cursor-pointer px-3 text-xs">
                    {isBusy ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Upload size={13} />
                    )}
                    <span>{isBusy ? "Scrubbing…" : "Drop or Choose"}</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      disabled={isBusy}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) void handleUploadForProduct(p, e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
