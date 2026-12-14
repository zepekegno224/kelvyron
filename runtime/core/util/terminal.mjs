// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Terminal-safe output (audit A410-03). Runtime text can carry agent- or user-written content
// (task titles, acceptance criteria, comments, provider output). Before it reaches a terminal,
// characters that a terminal may interpret instead of display are neutralized: C0 controls other
// than newline and tab (ESC starts escape sequences), DEL, C1 controls (U+009B is a one-character
// CSI), bidirectional overrides and isolates, zero-width and invisible format characters, and the
// Unicode line and paragraph separators.
// Cycle 2.12 (audit A411-03) adds other invisible or format characters that can hide text from a
// human reviewer: soft hyphen U+00AD, U+034F, Hangul fillers, Khmer U+17B4/U+17B5, U+180E, the
// deprecated format controls U+206A to U+206F, interlinear annotation U+FFF9 to U+FFFB, musical
// format controls U+1D173 to U+1D17A and the Unicode tag block U+E0000 to U+E007F. The u flag makes
// the class match whole code points, so a tag character (a surrogate pair) is one match.
// Cycle 2.13 (audit A412-01): the set is built from Unicode properties instead of a hand list, so
// that a whole category cannot be missed again: every control (Cc, except newline and tab), format
// (Cf), surrogate (Cs, a lone surrogate half), private use (Co) and default-ignorable code point
// (variation selectors U+FE00 to U+FE0F and U+E0100 to U+E01EF, Mongolian FVS, Hangul fillers
// U+115F/U+1160/U+3164/U+FFA0, U+034F, U+00AD, tags), noncharacters, the line and paragraph
// separators (Zl, Zp), and the blank-looking U+2800 braille pattern and U+1D159 (musical null notehead)
// listed explicitly. The v flag allows the set difference that keeps newline and tab.
const UNSAFE = /[[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2800\u115F\u1160\u3164\uFFA0\u{1D159}]--[\n\t]]/gv;
/** Text for a terminal: every unsafe character becomes a visible "?". */
export function terminalText(s) { return String(s).replace(/\r\n?/g, '\n').replace(UNSAFE, '?'); }

/** JSON for a terminal: unsafe characters stay in the data but are written as \u escapes (one per UTF-16 unit). */
export function terminalJson(s) { return String(s).replace(UNSAFE, (c) => [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')); }

/**
 * Text for human review of untrusted content (audit A411-01, "config trust"): every unsafe character
 * is shown as \u{HEX} instead of being replaced or removed, so that a hidden escape sequence or
 * invisible character is visible where it sits. A lone carriage return is shown too (it could move
 * the cursor back over a line); CRLF line ends are plain line ends.
 */
export function terminalVisible(s) {
  return String(s).replace(/\r\n/g, '\n').replace(/\r/g, '\\u{d}').replace(UNSAFE, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
}

export const TERMINAL_UNSAFE = UNSAFE;
