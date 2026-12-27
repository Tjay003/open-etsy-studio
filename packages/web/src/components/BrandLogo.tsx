export interface BrandLogoProps {
  className?: string;
  priority?: boolean;
}

export function BrandLogo({ className = "h-8", priority }: BrandLogoProps) {
  return (
    <span className="inline-flex items-center" data-testid="brand-logo">
      <img
        src="/brand/logo-lockup-light.svg"
        alt="Open Etsy Studio"
        className={`brand-logo-light w-auto ${className}`}
        loading={priority ? "eager" : "lazy"}
      />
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
