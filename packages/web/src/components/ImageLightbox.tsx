import { useEffect } from "react";
import { X } from "lucide-react";

export interface ImageLightboxProps {
  src: string | null;
  alt?: string;
  caption?: string;
  onClose: () => void;
}

export function ImageLightbox({ src, alt = "Preview image", caption, onClose }: ImageLightboxProps) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/75 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[92vh] max-w-5xl flex-col overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-lg"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hair bg-bg-2 px-4 py-2.5">
          <span className="truncate font-mono text-xs font-semibold text-ink">
            {caption || alt}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close image preview"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="flex items-center justify-center overflow-auto bg-bg p-3">
          <img src={src} alt={alt} className="max-h-[78vh] w-auto rounded-sm object-contain" />
        </div>
      </div>
    </div>
  );
}
