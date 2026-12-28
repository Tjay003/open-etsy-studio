import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  Chrome,
  Loader2,
  Pause,
  Pin,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { formatItemNumber } from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import type { ProductListItem, ShopRecord } from "../lib/types";
import { ScrubberDropzone } from "../components/ScrubberDropzone";

export interface HarvestPageProps {
  activeShop: ShopRecord | null;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

interface ExtensionQueueState {
  status?: string;
  items?: Array<{ url?: string; status?: string; error?: string }>;
}

export function HarvestPage({ activeShop, onToast }: HarvestPageProps) {
  const [title, setTitle] = useState("");
  const [quotationPrice, setQuotationPrice] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [referenceIndex, setReferenceIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [createdProduct, setCreatedProduct] = useState<ProductListItem | null>(null);
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [queueState, setQueueState] = useState<ExtensionQueueState | null>(null);
  const [bulkUrls, setBulkUrls] = useState("");
  const [autoQueueCopy, setAutoQueueCopy] = useState(true);

  const previews = useMemo(
    () => files.map((file) => ({ file, url: URL.createObjectURL(file) })),
    [files],
  );
  const previewsRef = useRef(previews);
  previewsRef.current = previews;

  useEffect(() => {
    return () => {
      previews.forEach((p) => URL.revokeObjectURL(p.url));
    };
  }, [previews]);

  useEffect(() => {
    const checkDom = () => {
      if (document.documentElement.getAttribute("data-etsy-extension-connected") === "true") {
        setExtensionConnected(true);
      }
    };
    checkDom();
    window.postMessage({ type: "ETSY_EXTENSION_PING" }, "*");
    window.postMessage({ type: "STUDIO_QUEUE_GET_STATE" }, "*");

    const handleMessage = (event: MessageEvent) => {
      if (event.source !== window || !event.data || typeof event.data !== "object") return;
      if (event.data.type === "ETSY_EXTENSION_PONG") {
        setExtensionConnected(true);
      } else if (event.data.type === "STUDIO_QUEUE_STATE") {
        setQueueState(event.data.queue ?? null);
      } else if (event.data.type === "STUDIO_QUEUE_ERROR" && event.data.error) {
        onToast({
          tone: "error",
          title: "Extension queue error",
          detail: String(event.data.error),
        });
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onToast]);

  // Global Ctrl+V clipboard image paste into the dropzone
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const images = Array.from(e.clipboardData?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (images.length === 0) return;
      e.preventDefault();
      const stamp = Date.now();
      const named = images.map((f, i) => {
        const ext = f.type.split("/")[1] || "png";
        return new File([f], `pasted-${stamp}-${i + 1}.${ext}`, { type: f.type });
      });
      setFiles((prev) => [...prev, ...named].slice(0, 48));
      onToast({ tone: "info", title: `Pasted ${named.length} image(s) from clipboard` });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [onToast]);

  const handleAddFiles = (incoming: File[]) => {
    setFiles((prev) => [...prev, ...incoming].slice(0, 48));
  };

  const handleRemoveFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setReferenceIndex((cur) => (index === cur ? 0 : index < cur ? Math.max(0, cur - 1) : cur));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShop) {
      onToast({ tone: "error", title: "Select a shop first" });
      return;
    }
    if (files.length === 0 && !title.trim()) {
      onToast({ tone: "error", title: "Add photos or a product title" });
      return;
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.set("shopId", activeShop.id);
      fd.set("title", title.trim() || files[0]?.name.replace(/\.[^.]+$/, "") || "Untitled product");
      fd.set("quotationPrice", quotationPrice.trim());
      fd.set("sourceUrl", sourceUrl.trim());
      fd.set("notes", notes.trim());
      if (files.length > 0) {
        fd.set("referenceIndex", String(Math.min(referenceIndex, files.length - 1)));
      }
      for (const file of files) fd.append("files", file);

      const res = await studioApi.createProduct(fd);
      setCreatedProduct(res.product);
      setTitle("");
      setQuotationPrice("");
      setSourceUrl("");
      setNotes("");
      setFiles([]);
      setReferenceIndex(0);
      onToast({
        tone: "ok",
        title: `Added ${formatItemNumber(res.product.item_number)}`,
        detail: `${res.images.length} photo${res.images.length === 1 ? "" : "s"} scrubbed & saved locally.`,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not add product",
        detail: err instanceof Error ? err.message : "Upload failed.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const validBulkUrls = bulkUrls
    .split(/\r?\n/)
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u));

  const handleEnqueueBulk = () => {
    if (validBulkUrls.length === 0) {
      onToast({ tone: "error", title: "Paste at least one product URL" });
      return;
    }
    window.postMessage(
      { type: "STUDIO_HARVEST_BULK", urls: validBulkUrls, autoQueueCopy },
      "*",
    );
    setBulkUrls("");
    onToast({ tone: "info", title: `Sent ${validBulkUrls.length} URL(s) to Clipper extension` });
  };

  const sendQueueCmd = (type: string) => {
    window.postMessage({ type }, "*");
  };

  const queueItems = queueState?.items ?? [];
  const queueRunning = queueState?.status === "running";
  const doneCount = queueItems.filter((i) => i.status === "done" || i.status === "completed").length;
  const failedCount = queueItems.filter((i) => i.status === "failed").length;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="mono-head">Step 1 · Add Products</p>
        <h1 className="font-display text-2xl font-bold text-ink">
          Add raw supplier photos &amp; specs
        </h1>
        <p className="text-sm text-muted">
          Drop photos, click to browse, or press <kbd className="rounded border border-hair bg-bg-2 px-1.5 font-mono text-[11px]">Ctrl+V</kbd> anywhere to paste screenshots. Sharp strips EXIF/C2PA automatically before saving to{" "}
          <strong className="text-ink">{activeShop?.shop_name ?? "your shop"}</strong>.
        </p>
      </header>

      {createdProduct && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border-2 border-line bg-ok-bg p-4 text-ok-fg shadow-hard-sm"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={20} aria-hidden="true" />
            <div>
              <div className="font-display text-sm font-bold">
                Added {formatItemNumber(createdProduct.item_number)} — {createdProduct.title}
              </div>
              <div className="text-xs opacity-90">
                Raw photos cleaned &amp; ready for your AI agent or Studio workbench.
              </div>
            </div>
          </div>
          <Link to={`/studio/${createdProduct.id}`} className="btn-primary min-h-[36px] text-xs">
            <span>Open in Studio →</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Link>
        </div>
      )}

      {/* Chrome Clipper Bulk Queue */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Chrome size={17} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-ink">
              Chrome Clipper Bulk Harvest Queue
            </h2>
          </div>
          <span
            className={`chip border-line ${
              extensionConnected ? "bg-ok-bg text-ok-fg" : "bg-bg-2 text-muted"
            }`}
          >
            {extensionConnected ? "Extension Connected" : "Extension Not Detected"}
          </span>
        </div>

        <textarea
          rows={3}
          value={bulkUrls}
          onChange={(e) => setBulkUrls(e.target.value)}
          placeholder={"https://www.aliexpress.com/item/1234567890.html\nhttps://www.aliexpress.us/item/9876543210.html"}
          className="input min-h-[80px] py-2 font-mono text-xs"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
            <input
              type="checkbox"
              checked={autoQueueCopy}
              onChange={(e) => setAutoQueueCopy(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            Auto-queue copy when product lands
          </label>
          <button
            type="button"
            disabled={!extensionConnected || validBulkUrls.length === 0}
            onClick={handleEnqueueBulk}
            className="btn-primary min-h-[36px] text-xs"
          >
            <Play size={13} />
            <span>
              Start harvest · {validBulkUrls.length}{" "}
              {validBulkUrls.length === 1 ? "link" : "links"}
            </span>
          </button>
        </div>

        {queueItems.length > 0 && (
          <div className="space-y-2 border-t border-hair pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs text-muted">
                Queue: {doneCount}/{queueItems.length} done
                {failedCount > 0 ? ` · ${failedCount} failed` : ""} ({queueState?.status ?? "idle"})
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    sendQueueCmd(queueRunning ? "STUDIO_QUEUE_PAUSE" : "STUDIO_QUEUE_RESUME")
                  }
                  className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                >
                  {queueRunning ? <Pause size={12} /> : <Play size={12} />}
                  <span>{queueRunning ? "Pause" : "Resume"}</span>
                </button>
                {failedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => sendQueueCmd("STUDIO_QUEUE_RETRY")}
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <RotateCcw size={12} />
                    <span>Retry Failed</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => sendQueueCmd("STUDIO_QUEUE_CLEAR")}
                  className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="max-h-40 divide-y divide-hair overflow-y-auto rounded-control border border-hair bg-bg">
              {queueItems.map((item, idx) => (
                <div
                  key={`${item.url}-${idx}`}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
                >
                  <span className="truncate font-mono text-ink">{item.url}</span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
                      item.status === "done" || item.status === "completed"
                        ? "border-line bg-ok-bg text-ok-fg"
                        : item.status === "failed"
                          ? "border-line bg-danger-bg text-danger-fg"
                          : "border-hair bg-card text-muted"
                    }`}
                  >
                    {item.status ?? "pending"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Manual Upload Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="card space-y-5 p-6">
        <ScrubberDropzone
          label={
            files.length > 0
              ? `Drop more photos or Ctrl+V (${files.length} selected)`
              : "Drop supplier photos here, click to browse, or press Ctrl+V"
          }
          disabled={submitting}
          onFiles={handleAddFiles}
        />

        {previews.length > 0 && (
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5">
            {previews.map((item, idx) => {
              const isRef = idx === referenceIndex;
              return (
                <div
                  key={`${item.file.name}-${idx}`}
                  className={`overflow-hidden rounded-control border-2 bg-bg ${
                    isRef ? "border-accent" : "border-hair"
                  }`}
                >
                  <div className="relative aspect-square bg-bg-2">
                    <img
                      src={item.url}
                      alt={item.file.name}
                      className="h-full w-full object-cover"
                    />
                    {isRef && (
                      <span className="absolute left-1 top-1 rounded-full border border-ink bg-accent px-1.5 font-mono text-[9px] font-bold text-accent-on">
                        REF
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemoveFile(idx)}
                      aria-label={`Remove ${item.file.name}`}
                      className="absolute right-1 top-1 inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border border-line bg-card text-danger-fg"
                    >
                      <Trash2 size={10} aria-hidden="true" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReferenceIndex(idx)}
                    className={`flex w-full cursor-pointer items-center justify-center gap-1 py-1 text-[10px] font-bold ${
                      isRef ? "bg-accent text-accent-on" : "bg-card text-muted hover:text-ink"
                    }`}
                  >
                    <Pin size={10} />
                    <span>{isRef ? "Reference" : "Set REF"}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="harvest-title" className="label">
              Working title
            </label>
            <input
              id="harvest-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Ribbed ceramic table lamp"
              className="input"
            />
          </div>
          <div>
            <label htmlFor="harvest-cost" className="label">
              Supplier cost (USD)
            </label>
            <input
              id="harvest-cost"
              value={quotationPrice}
              onChange={(e) => setQuotationPrice(e.target.value)}
              placeholder="e.g. 12.50"
              className="input font-mono"
            />
          </div>
        </div>

        <div>
          <label htmlFor="harvest-source-url" className="label">
            Source URL (optional)
          </label>
          <input
            id="harvest-source-url"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="https://www.aliexpress.com/item/..."
            className="input"
          />
        </div>

        <div>
          <label htmlFor="harvest-notes" className="label">
            Specs, dimensions &amp; agent notes
          </label>
          <textarea
            id="harvest-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Materials, measurements, what is in the box, plug type, or angles to emphasize."
            className="input min-h-[88px] py-2"
          />
        </div>

        <div className="flex justify-end">
          <button type="submit" disabled={submitting} className="btn-primary px-5">
            {submitting && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
            <span>Scrub &amp; Add Product</span>
          </button>
        </div>
      </form>
    </div>
  );
}
