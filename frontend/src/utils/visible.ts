// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Runtime strings shown to people (task titles, approval actions and reasons, command lines) can
// carry characters that render as nothing or reorder the text around them: C0 and C1 controls,
// bidirectional overrides and isolates, zero width and other format characters, and fillers that
// look blank. This mirrors the backend terminal filter: each such character is replaced by a
// visible `\u{XXXX}` marker, so the text a person reads is the text the runtime holds.
// Tab and newline are kept (they are visible as layout). Ids used for API calls are not changed;
// only display copies go through this function.

// Cycle 2.14 (audit A413-03): the set is the backend one (runtime/core/util/terminal.mjs), built
// from Unicode properties: every control (Cc) except tab and newline, format (Cf), lone surrogate
// half (Cs), private use (Co), line and paragraph separator (Zl, Zp), default-ignorable code point
// (variation selectors, Mongolian FVS, Hangul fillers, U+034F, U+00AD, tags), noncharacters, and the
// blank-looking U+2800 braille pattern and U+1D159. The u flag makes a lone surrogate one match and
// a supplementary character (tag, U+E0100) one match. The negative lookahead keeps tab and newline.
const UNSAFE = /(?![\t\n])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2800\u115F\u1160\u3164\uFFA0\u{1D159}]/gu;

/** Replaces invisible or reordering characters with a visible `\u{XXXX}` marker. */
export function visibleText(s: string): string {
  return s.replace(UNSAFE, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`);
}

/** Same as visibleText, for nullable fields. */
export const visibleOrNull = (s: string | null): string | null => (s == null ? s : visibleText(s));
