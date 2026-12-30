export interface BrandLogoProps {
  className?: string;
  priority?: boolean;
}

export function BrandLogo({ className = "h-10", priority }: BrandLogoProps) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2.5" data-testid="brand-logo">
      <BrandMark className={`${className} w-auto shrink-0`} priority={priority} />
      <span className="flex min-w-0 flex-col leading-none">
        <span className="truncate font-display text-[16px] font-bold tracking-[-0.02em] text-ink">
          Open Etsy Studio
        </span>
        <span className="mt-1 truncate font-mono text-[9.5px] font-semibold uppercase tracking-[0.06em] text-muted">
          supplier to storefront
        </span>
      </span>
    </span>
  );
}

export function BrandMark({ className = "h-8 w-8", priority }: BrandLogoProps) {
  return (
    <span className="inline-flex items-center" data-testid="brand-mark">
      <img
        src="/brand/logo-mark-light.svg"
        alt="Open Etsy Studio"
        className={`brand-logo-light ${className}`}
        loading={priority ? "eager" : "lazy"}
      />
    </span>
  );
}
