import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CheckCircle2, Chrome, Loader2, Trash2 } from "lucide-react";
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
  const [submitting, setSubmitting] = useState(false);
  const [createdProduct, setCreatedProduct] = useState<ProductListItem | null>(null);
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [queueState, setQueueState] = useState<ExtensionQueueState | null>(null);
  const [bulkUrls, setBulkUrls] = useState("");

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
        onToast({ tone: "error", title: "Extension queue error", detail: String(event.data.error) });
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onToast]);

  const handleAddFiles = (incoming: File[]) => {
    setFiles((prev) => [...prev, ...incoming]);
  };

  const handleRemoveFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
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
      for (const file of files) fd.append("files", file);

      const res = await studioApi.createProduct(fd);
      setCreatedProduct(res.product);
      setTitle("");
      setQuotationPrice("");
      setSourceUrl("");
      setNotes("");
      setFiles([]);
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

  const handleEnqueueBulk = () => {
    const urls = bulkUrls
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u));
    if (urls.length === 0) {
      onToast({ tone: "error", title: "Paste at least one product URL" });
      return;
    }
    window.postMessage(
      { type: "STUDIO_HARVEST_BULK", urls, autoQueueCopy: false },
      "*",
    );
    setBulkUrls("");
    onToast({ tone: "info", title: `Sent ${urls.length} URL(s) to Clipper extension` });
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="mono-head">Step 1 · Add Products</p>
        <h1 className="font-display text-2xl font-bold text-ink">
          Add raw supplier photos & specs
        </h1>
        <p className="text-sm text-muted">
          Drop photos from AliExpress, suppliers, or your computer. Sharp strips EXIF, XMP, IPTC,
          and C2PA metadata automatically before saving to{" "}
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
                Raw photos cleaned & ready for your AI agent or Studio workbench.
              </div>
            </div>
          </div>
          <Link
            to={`/studio/${createdProduct.id}`}
            className="btn-primary min-h-[36px] text-xs"
          >
            <span>Open in Studio →</span>
            <ArrowRight size={13} aria-hidden="true" />
          </Link>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="card space-y-5 p-6">
        <ScrubberDropzone
          label={
            files.length > 0
              ? `Drop more photos (${files.length} selected)`
              : "Drop supplier photos here, or click to browse"
          }
          disabled={submitting}
          onFiles={handleAddFiles}
        />

        {files.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {files.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-control border border-hair bg-bg px-2.5 py-2 text-xs"
              >
                <span className="truncate font-mono text-[11px] text-ink">{file.name}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveFile(idx)}
                  aria-label={`Remove ${file.name}`}
                  className="cursor-pointer text-muted hover:text-danger-fg"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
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
            Specs, dimensions & agent notes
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
            <span>Scrub & Add Product</span>
          </button>
        </div>
      </form>

      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Chrome size={17} className="text-accent-text" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-ink">
              Chrome Clipper Bulk Queue Bridge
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

        <p className="text-xs text-muted">
          Paste AliExpress or supplier URLs (one per line) to send directly to the paired Open Etsy
          Studio Clipper extension via <code className="font-mono">window.postMessage</code>.
        </p>

        <textarea
          rows={3}
          value={bulkUrls}
          onChange={(e) => setBulkUrls(e.target.value)}
          placeholder="https://www.aliexpress.com/item/1234567890.html"
          className="input min-h-[76px] py-2 font-mono text-xs"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-[11px] text-muted">
            {queueState?.items && queueState.items.length > 0
              ? `Extension queue: ${queueState.items.length} item(s) · ${queueState.status ?? "idle"}`
              : "No items in extension queue"}
          </div>
          <button
            type="button"
            disabled={!extensionConnected || !bulkUrls.trim()}
            onClick={handleEnqueueBulk}
            className="btn-secondary min-h-[36px] text-xs"
          >
            Send URLs to Clipper
          </button>
        </div>
      </section>
    </div>
  );
}
