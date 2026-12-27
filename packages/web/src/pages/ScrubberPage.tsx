import { useState } from "react";
import { Download, Eye, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { studioApi } from "../lib/api";
import { formatBytes, type ScrubberResultItem } from "../lib/types";
import { base64ToBytes, base64ToDataUrl, triggerBlobDownload } from "../lib/upload";
import { ForensicsAuditModal } from "../components/ForensicsAuditModal";
import { ScrubberDropzone } from "../components/ScrubberDropzone";

export interface ScrubberPageProps {
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

export function ScrubberPage({ onToast }: ScrubberPageProps) {
  const [results, setResults] = useState<ScrubberResultItem[]>([]);
  const [processing, setProcessing] = useState(false);
  const [packingZip, setPackingZip] = useState(false);
  const [auditItem, setAuditItem] = useState<ScrubberResultItem | null>(null);

  const handleFiles = async (files: File[]) => {
    setProcessing(true);
    try {
      const cleaned = await studioApi.scrubFiles(files);
      setResults((prev) => [...cleaned, ...prev]);
      onToast({
        tone: "ok",
        title: `Scrubbed ${cleaned.length} photo${cleaned.length === 1 ? "" : "s"}`,
        detail: "Zero EXIF, XMP, IPTC, ICC, or C2PA markers remain.",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Scrub failed",
        detail: err instanceof Error ? err.message : "Could not process files.",
      });
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadAllZip = async () => {
    if (results.length === 0) return;
    setPackingZip(true);
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const item of results) {
        zip.file(item.cleanName, base64ToBytes(item.cleanBase64));
      }
      const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
      triggerBlobDownload(bytes, `clean-photos-${new Date().toISOString().slice(0, 10)}.zip`, "application/zip");
      onToast({ tone: "ok", title: "Clean ZIP downloaded" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "ZIP download failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPackingZip(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Step 4 · Photo Cleaner</p>
          <h1 className="font-display text-2xl font-bold text-ink">Sharp Metadata Scrubber</h1>
          <p className="mt-1 text-sm text-muted">
            Strip EXIF, GPS, XMP DigitalSourceType, IPTC, ICC profiles, and C2PA/JUMBF manifests
            100% locally. Files are never sent to any external server.
          </p>
        </div>

        {results.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={packingZip}
              onClick={() => void handleDownloadAllZip()}
              className="btn-primary min-h-[38px] text-xs"
            >
              {packingZip ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>Download All (.zip)</span>
            </button>
            <button
              type="button"
              onClick={() => setResults([])}
              className="btn-secondary min-h-[38px] text-xs"
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        )}
      </header>

      <div className="card p-5">
        <ScrubberDropzone
          label={processing ? "Scrubbing images locally…" : "Drop PNG, JPG, or WebP photos to clean"}
          disabled={processing}
          onFiles={(files) => void handleFiles(files)}
        />
      </div>

      {results.length > 0 && (
        <div className="space-y-3">
          {results.map((item, idx) => {
            const dataUrl = base64ToDataUrl(item.cleanBase64, item.mimeType);
            return (
              <div
                key={`${item.cleanName}-${idx}`}
                className="flex flex-wrap items-center gap-4 rounded-card border-2 border-line bg-card p-3 shadow-hard-xs"
              >
                <img
                  src={dataUrl}
                  alt={item.cleanName}
                  className="h-16 w-16 shrink-0 rounded-control border border-line bg-bg-2 object-cover"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="truncate font-display text-sm font-bold text-ink">
                    {item.originalName}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                    <span>
                      {formatBytes(item.beforeBytes)} → <strong className="text-ink">{formatBytes(item.afterBytes)}</strong>
                    </span>
                    <span className="chip border-line bg-ok-bg text-ok-fg">
                      <ShieldCheck size={11} aria-hidden="true" />
                      {item.removedCount} marker{item.removedCount === 1 ? "" : "s"} stripped
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAuditItem(item)}
                    className="btn-secondary min-h-[34px] px-3 text-xs"
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>Audit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerBlobDownload(base64ToBytes(item.cleanBase64), item.cleanName, item.mimeType)
                    }
                    className="btn-primary min-h-[34px] px-3 text-xs"
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>Download</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {auditItem && (
        <ForensicsAuditModal
          open={true}
          onClose={() => setAuditItem(null)}
          fileName={auditItem.originalName}
          cleanFileName={auditItem.cleanName}
          audit={auditItem.audit}
          sanitizedDataUrl={base64ToDataUrl(auditItem.cleanBase64, auditItem.mimeType)}
        />
      )}
    </div>
  );
}
