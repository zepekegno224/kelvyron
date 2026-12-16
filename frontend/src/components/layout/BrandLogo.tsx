// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
/** Product name, as the logo writes it. */
export const PRODUCT_NAME = 'KELVYRON';

/*
 * KELVYRON brand artwork from public/ (kelvyron-*.svg), drawn as a CSS background on an element
 * with role="img" rather than an <img>: the page renders no <img> element of its own, which the
 * "backend text is rendered as text" tests rely on. The styles (src/styles/index.css, "Brand")
 * pick the light logo (navy wordmark) on the light theme and the dark logo (white wordmark) on the
 * dark theme, following <html data-theme>. The symbol reads on both, for compact placements.
 */

/** The tagline of the logo, as the artwork writes it (a brand text, never translated). */
export const TAGLINE = 'INTELLIGENCE INTO ACTION.';

/**
 * Horizontal logo: the symbol and the wordmark from the artwork, the tagline as text under the
 * wordmark (the artwork's own tagline is too small to read at this size). Give a width; the height
 * follows (about 0.18 of the width, plus the tagline line). About 195 px wide, the tagline is as
 * wide as the wordmark.
 */
export function BrandLogo({ className = '' }: { className?: string }) {
  return (
    <span role="img" aria-label={PRODUCT_NAME} className={`flex shrink-0 flex-col ${className}`}>
      <span aria-hidden className="brand-art" />
      <span aria-hidden className="brand-tagline">{TAGLINE}</span>
    </span>
  );
}

/** Standalone symbol. The artwork is 4:3: give a display, a height and a width. */
export function BrandSymbol({ className = '' }: { className?: string }) {
  return <span role="img" aria-label={PRODUCT_NAME} className={`brand-symbol shrink-0 ${className}`} />;
}
