import { useRef, useState } from "react";
import { ShieldCheck, Upload } from "lucide-react";

export interface ScrubberDropzoneProps {
  label: string;
  hint?: string;
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}

export function ScrubberDropzone({
  label,
  hint = "PNG, JPG, or WebP · Sharp strips EXIF, XMP, IPTC, ICC & C2PA locally",
  multiple = true,
  disabled = false,
  onFiles,
}: ScrubberDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const acceptFiles = (list: FileList | null) => {
    if (!list || disabled) return;
    const files = Array.from(list).filter(
      (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name),
    );
    if (files.length > 0) onFiles(files);
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !disabled) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        acceptFiles(e.dataTransfer.files);
      }}
      className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed p-6 text-center transition ${
        dragging
          ? "border-accent bg-accent-soft text-ink"
          : "border-line bg-bg-2 text-ink hover:bg-accent-soft/50"
      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple={multiple}
        disabled={disabled}
        className="hidden"
        onChange={(e) => {
          acceptFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <span className="inline-flex h-11 w-11 items-center justify-center rounded-control border border-line bg-card text-accent-text shadow-hard-xs">
        <Upload size={20} aria-hidden="true" />
      </span>
      <span className="font-display text-sm font-bold text-ink">{label}</span>
      <span className="inline-flex items-center gap-1.5 text-xs text-muted">
        <ShieldCheck size={13} className="text-ok-fg" aria-hidden="true" />
        <span>{hint}</span>
      </span>
    </div>
  );
}
