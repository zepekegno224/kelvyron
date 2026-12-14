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

/** Horizontal logo. The artwork is 4:1: give a display, a height and a width four times it. */
export function BrandLogo({ className = '' }: { className?: string }) {
  return <span role="img" aria-label={PRODUCT_NAME} className={`brand-logo shrink-0 ${className}`} />;
}

/** Standalone symbol. The artwork is 4:3: give a display, a height and a width. */
export function BrandSymbol({ className = '' }: { className?: string }) {
  return <span role="img" aria-label={PRODUCT_NAME} className={`brand-symbol shrink-0 ${className}`} />;
}
