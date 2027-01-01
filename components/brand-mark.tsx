import { useId } from "react";

// NekoDeck's mark: a cat-eared folded note silhouette with cutout eyes on an
// indigo-violet squircle. Keep in sync with public/icon.svg (logoSvg in
// lib/workspace-theme.ts). A workspace's accent (#277) recolours the tile and
// the glyph through --logo-* (app/globals.css .brand-mark); without one the
// attributes below are what shows.
export function BrandMark({ size = 32 }: { size?: number }) {
  const id = useId();
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop className="brand-mark-from" offset="0" stopColor="#4146e6" />
          <stop className="brand-mark-to" offset="1" stopColor="#6a3fe0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${id})`} />
      <path
        className="brand-mark-ink"
        fill="#fff"
        fillRule="evenodd"
        d="M7.2 13.4C7 9.6 7.8 7 9.1 6.7C10.1 6.5 11.7 8.1 13 9.8Q16 9 19 9.8C20.3 8.1 21.9 6.5 22.9 6.7C24.2 7 25 9.6 24.8 13.4C25.3 14.3 25.4 15.2 25.4 16.4L25.4 19.2L20.8 19.2Q18.4 19.2 18.4 21.6L18.4 25.4L11.8 25.4Q6.6 25.4 6.6 20.2L6.6 16.4C6.6 15.2 6.7 14.3 7.2 13.4ZM11.4 14.6A1.2 1.65 0 1 0 13.8 14.6A1.2 1.65 0 1 0 11.4 14.6ZM18.2 14.6A1.2 1.65 0 1 0 20.6 14.6A1.2 1.65 0 1 0 18.2 14.6Z"
      />
      <path
        className="brand-mark-ink"
        fill="#fff"
        opacity=".74"
        d="M19.7 25.2L19.7 21.8Q19.7 20.5 21 20.5L24.9 20.5Z"
      />
    </svg>
  );
}
