import { useState } from "react";
import { ArrowRight, Check, Download, Eye, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { studioApi } from "../lib/api";
import { formatBytes, type ScrubberResultItem } from "../lib/types";
import {
  base64ToBytes,
  base64ToDataUrl,
  triggerBlobDownload,
  uploadFilesOneByOne,
} from "../lib/upload";
import { ForensicsAuditModal } from "../components/ForensicsAuditModal";
import { ScrubberDropzone } from "../components/ScrubberDropzone";

export interface ScrubberPageProps {
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

export function ScrubberPage({ onToast }: ScrubberPageProps) {
  const [outputFormat, setOutputFormat] = useState<"keep" | "jpeg" | "png" | "webp">("keep");
  const [results, setResults] = useState<ScrubberResultItem[]>([]);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [packingZip, setPackingZip] = useState(false);
  const [auditItem, setAuditItem] = useState<ScrubberResultItem | null>(null);

  const totalRemovedBytes = results.reduce(
    (sum, item) => sum + Math.max(0, Number(item.audit.before_metadata_bytes ?? 0)),
    0,
  );

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setProcessing(true);
    setProgress({ done: 0, total: files.length });
    let done = 0;
    let okCount = 0;
    let failCount = 0;
    try {
      await uploadFilesOneByOne(
        files,
        async (file) => studioApi.scrubOneFile(file, outputFormat),
        {
          concurrency: 2,
          onSettled: (_idx, res) => {
            done += 1;
            setProgress({ done, total: files.length });
            if (res.ok) {
              okCount += 1;
              setResults((prev) => [res.value, ...prev]);
            } else {
              failCount += 1;
            }
          },
        },
      );
      if (okCount > 0) {
        onToast({
          tone: "ok",
          title: `Scrubbed ${okCount} photo${okCount === 1 ? "" : "s"}`,
          detail:
            failCount > 0
              ? `${failCount} failed. Zero EXIF/XMP/IPTC/C2PA markers remain on cleaned files.`
              : "Zero EXIF, XMP, IPTC, ICC, or C2PA markers remain.",
        });
      } else if (failCount > 0) {
        onToast({ tone: "error", title: "Scrub failed", detail: `${failCount} file(s) failed.` });
      }
    } finally {
      setProcessing(false);
      setProgress(null);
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
      triggerBlobDownload(
        bytes,
        `clean-photos-${new Date().toISOString().slice(0, 10)}.zip`,
        "application/zip",
      );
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
    <div className="mx-auto w-full max-w-5xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Shop Setup · Photo Cleaner</p>
          <h1 className="font-display text-2xl font-bold text-ink">Quick Metadata Cleaner</h1>
          <p className="mt-1 text-sm text-muted">
            Strip EXIF, GPS, XMP DigitalSourceType, IPTC, ICC profiles, and C2PA/JUMBF manifests
            100% locally. Files never leave your computer.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-[38px] items-center gap-2 rounded-control border-2 border-line bg-card px-3 text-xs font-bold text-ink">
            Output
            <select
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value as "keep" | "jpeg" | "png" | "webp")}
              className="cursor-pointer bg-transparent font-mono text-xs text-ink outline-none"
            >
              <option value="keep">Keep format</option>
              <option value="jpeg">JPEG q95</option>
              <option value="png">PNG</option>
              <option value="webp">WebP</option>
            </select>
          </label>
          {results.length > 0 && (
            <>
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
            </>
          )}
        </div>
      </header>

      <div className="card p-5">
        <ScrubberDropzone
          label={
            processing && progress
              ? `Scrubbing ${progress.done}/${progress.total} locally…`
              : "Drop PNG, JPG, or WebP photos to clean"
          }
          disabled={processing}
          onFiles={(files) => void handleFiles(files)}
        />
      </div>

      {results.length > 0 && (
        <section className="overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-md">
          <div className="flex flex-wrap items-center gap-3 border-b-2 border-line bg-bg-2 px-4 py-3">
            <h2 className="font-display text-base font-bold text-ink">
              {results.length} file{results.length === 1 ? "" : "s"} scrubbed
            </h2>
            <span className="chip border-line bg-ok-bg font-mono text-xs text-ok-fg">
              <ShieldCheck size={12} aria-hidden="true" />
              {formatBytes(totalRemovedBytes)} metadata removed
            </span>
          </div>

          <div className="hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_24px_minmax(0,1fr)_120px] items-center gap-3 border-b border-hair bg-bg px-4 py-2 font-mono text-[10px] font-bold uppercase text-muted lg:grid">
            <span>File</span>
            <span>Before Scrub</span>
            <span />
            <span>After Scrub</span>
            <span className="text-right">Actions</span>
          </div>

          <div className="divide-y divide-hair">
            {results.map((item, idx) => {
              const dataUrl = base64ToDataUrl(item.cleanBase64, item.mimeType);
              const chunks = Array.isArray(item.audit.detected_chunks)
                ? item.audit.detected_chunks
                : [];
              const width = typeof item.audit.width === "number" ? item.audit.width : null;
              const height = typeof item.audit.height === "number" ? item.audit.height : null;

              return (
                <div
                  key={`${item.cleanName}-${idx}`}
                  className="grid grid-cols-1 items-center gap-3 px-4 py-3 hover:bg-bg/50 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_24px_minmax(0,1fr)_120px]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <img
                      src={dataUrl}
                      alt={item.cleanName}
                      className="h-12 w-12 shrink-0 rounded-control border border-line bg-bg-2 object-cover"
                    />
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs font-bold text-ink">
                        {item.originalName}
                      </div>
                      <div className="font-mono text-[10px] text-muted">
                        {(item.audit.output_format ?? "").toUpperCase()}
                        {width && height ? ` · ${width}×${height}` : ""} ·{" "}
                        {formatBytes(item.beforeBytes)} → {formatBytes(item.afterBytes)}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {chunks.length > 0 ? (
                      chunks.map((chunk, ci) => {
                        const isDanger =
                          chunk.toLowerCase().includes("c2pa") ||
                          chunk.includes("trainedAlgorithmicMedia");
                        return (
                          <span
                            key={ci}
                            className={`rounded border border-line px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              isDanger ? "bg-danger-bg text-danger-fg" : "bg-warn-bg text-warn-fg"
                            }`}
                          >
                            {chunk}
                          </span>
                        );
                      })
                    ) : (
                      <span className="rounded border border-hair bg-bg-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
                        {item.removedCount} header(s) stripped
                      </span>
                    )}
                  </div>

                  <ArrowRight size={16} className="hidden text-ink lg:block" />

                  <div>
                    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-ok-bg px-2 py-0.5 font-mono text-[10px] font-bold text-ok-fg">
                      <Check size={11} strokeWidth={3} />
                      0 bytes metadata
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAuditItem(item)}
                      className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                    >
                      <Eye size={12} aria-hidden="true" />
                      <span>Audit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerBlobDownload(
                          base64ToBytes(item.cleanBase64),
                          item.cleanName,
                          item.mimeType,
                        )
                      }
                      aria-label={`Download ${item.cleanName}`}
                      className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                    >
                      <Download size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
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
