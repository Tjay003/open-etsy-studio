import { useState } from "react";
import { ArrowRight, Check, Copy, Download, ShieldCheck, X } from "lucide-react";
import { formatBytes, type ScrubAudit, type ScrubAuditMarker } from "../lib/types";

export interface ForensicsAuditModalProps {
  open: boolean;
  onClose: () => void;
  fileName: string;
  cleanFileName?: string;
  audit: ScrubAudit;
  sanitizedDataUrl?: string;
}

export function ForensicsAuditModal({
  open,
  onClose,
  fileName,
  cleanFileName,
  audit,
  sanitizedDataUrl,
}: ForensicsAuditModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const detected = Array.isArray(audit.detected_chunks) ? audit.detected_chunks : [];
  const defaultRows: ScrubAuditMarker[] = [
    {
      name: "C2PA / JUMBF manifest",
      detail:
        audit.input_format === "png"
          ? "PNG caBX chunk"
          : audit.input_format === "webp"
            ? "WebP C2PA RIFF"
            : "JPEG APP11 0xFFEB",
      before: detected.some((c) => c.toLowerCase().includes("c2pa") || c.toLowerCase().includes("cabx"))
        ? `Found ${formatBytes(audit.before_metadata_bytes)}`
        : "None",
      status: detected.some((c) => c.toLowerCase().includes("c2pa") || c.toLowerCase().includes("cabx"))
        ? "danger"
        : "none",
      after: detected.some((c) => c.toLowerCase().includes("c2pa") || c.toLowerCase().includes("cabx"))
        ? "Stripped"
        : "None",
    },
    {
      name: "XMP DigitalSourceType",
      detail: detected.some((c) => c.includes("trainedAlgorithmicMedia"))
        ? "trainedAlgorithmicMedia"
        : "Embedded XMP packet",
      before: detected.some((c) => c.toUpperCase().includes("XMP")) ? "Found XMP" : "None",
      status: detected.some((c) => c.includes("trainedAlgorithmicMedia"))
        ? "danger"
        : detected.some((c) => c.toUpperCase().includes("XMP"))
          ? "warning"
          : "none",
      after: detected.some((c) => c.toUpperCase().includes("XMP")) ? "Stripped" : "None",
    },
    {
      name: "EXIF metadata",
      detail: "Software, Camera, GPS, DateTime",
      before: detected.some((c) => c.toLowerCase().includes("exif")) ? "Found EXIF" : "None",
      status: detected.some((c) => c.toLowerCase().includes("exif")) ? "warning" : "none",
      after: detected.some((c) => c.toLowerCase().includes("exif")) ? "Stripped" : "None",
    },
    {
      name: "IPTC / Photoshop",
      detail: "Credit, Source, Creator tool",
      before: detected.some((c) => c.toUpperCase().includes("IPTC")) ? "Found IPTC" : "None",
      status: detected.some((c) => c.toUpperCase().includes("IPTC")) ? "warning" : "none",
      after: detected.some((c) => c.toUpperCase().includes("IPTC")) ? "Stripped" : "None",
    },
    {
      name: "ICC color profile",
      detail: "Normalized to clean sRGB",
      before: detected.some((c) => c.toLowerCase().includes("icc")) ? "Embedded ICC" : "None",
      status: detected.some((c) => c.toLowerCase().includes("icc")) ? "warning" : "none",
      after: "Clean sRGB",
    },
    {
      name: "PNG text chunks",
      detail: "caBX / tEXt / iTXt / zTXt / eXIf",
      before: detected.some((c) =>
        ["cabx", "text", "itxt", "ztxt", "exif"].some((k) => c.toLowerCase().includes(k)),
      )
        ? "Found chunks"
        : "None",
      status: detected.some((c) =>
        ["cabx", "text", "itxt", "ztxt", "exif"].some((k) => c.toLowerCase().includes(k)),
      )
        ? "warning"
        : "none",
      after: detected.some((c) =>
        ["cabx", "text", "itxt", "ztxt", "exif"].some((k) => c.toLowerCase().includes(k)),
      )
        ? "Stripped"
        : "None",
    },
  ];

  const rows =
    Array.isArray(audit.markers) && audit.markers.length > 0 ? audit.markers : defaultRows;

  const badgeClass = (status: string) => {
    if (status === "danger") return "bg-danger-bg text-danger-fg";
    if (status === "warning") return "bg-warn-bg text-warn-fg";
    return "bg-bg-2 text-muted";
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(audit, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDownload = () => {
    if (!sanitizedDataUrl) return;
    const link = document.createElement("a");
    link.href = sanitizedDataUrl;
    link.download = cleanFileName || `clean-${fileName}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Metadata forensics audit"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/55 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-[760px] max-w-full flex-col overflow-hidden rounded-card border-2 border-line bg-card text-ink shadow-hard-lg"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hair bg-bg-2 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-line bg-ok-bg text-ok-fg">
              <ShieldCheck size={18} aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-ink">Forensics audit report</h2>
              <p className="font-mono text-xs text-muted">{fileName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close forensics audit"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-control border border-hair bg-bg p-3">
              <div className="mono-head">Original size</div>
              <div className="mt-1 font-display text-lg font-bold text-ink">
                {formatBytes(audit.before_bytes)}
              </div>
            </div>
            <div className="rounded-control border border-hair bg-bg p-3">
              <div className="mono-head">Clean size</div>
              <div className="mt-1 font-display text-lg font-bold text-ink">
                {formatBytes(audit.after_bytes)}
              </div>
            </div>
            <div className="rounded-control border border-hair bg-ok-bg p-3">
              <div className="mono-head text-ok-fg">Remaining metadata</div>
              <div className="mt-1 font-display text-lg font-bold text-ok-fg">
                {Array.isArray(audit.remaining_chunks) ? audit.remaining_chunks.length : 0} bytes
              </div>
            </div>
          </div>

          <div className="overflow-hidden rounded-control border border-line">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hair bg-bg-2">
                  <th className="px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-muted">
                    Marker
                  </th>
                  <th className="px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-muted">
                    Before
                  </th>
                  <th className="px-2 py-2" aria-hidden="true" />
                  <th className="px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-muted">
                    After
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair">
                {rows.map((row) => (
                  <tr key={row.name} className="bg-card">
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-ink">{row.name}</div>
                      <div className="text-[11px] text-muted">{row.detail}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${badgeClass(row.status)}`}
                      >
                        {row.before}
                      </span>
                    </td>
                    <td className="px-1 py-2.5 text-muted">
                      <ArrowRight size={12} aria-hidden="true" />
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="inline-flex rounded-full bg-ok-bg px-2 py-0.5 font-mono text-[10px] font-semibold text-ok-fg">
                        {row.after}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair bg-bg-2 px-5 py-3">
          <button type="button" onClick={() => void handleCopyJson()} className="btn-secondary min-h-[36px] text-xs">
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            <span>{copied ? "Copied JSON" : "Copy Audit JSON"}</span>
          </button>
          <div className="flex items-center gap-2">
            {sanitizedDataUrl && (
              <button type="button" onClick={handleDownload} className="btn-primary min-h-[36px] text-xs">
                <Download size={14} aria-hidden="true" />
                <span>Download Clean</span>
              </button>
            )}
            <button type="button" onClick={onClose} className="btn-secondary min-h-[36px] text-xs">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
