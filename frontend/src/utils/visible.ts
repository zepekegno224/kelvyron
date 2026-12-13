// Runtime strings shown to people (task titles, approval actions and reasons, command lines) can
// carry characters that render as nothing or reorder the text around them: C0 and C1 controls,
// bidirectional overrides and isolates, zero width and other format characters, and fillers that
// look blank. This mirrors the backend terminal filter: each such character is replaced by a
// visible `\u{XXXX}` marker, so the text a person reads is the text the runtime holds.
// Tab and newline are kept (they are visible as layout). Ids used for API calls are not changed;
// only display copies go through this function.

// \p{Cc} controls, \p{Cf} format (bidi controls, zero width, soft hyphen, U+FEFF, U+FFF9-FFFB,
// musical format), \p{Zl}\p{Zp} separators, plus blank-looking letters and marks: U+034F,
// U+115F, U+1160, U+17B4, U+17B5, U+180B-180F, U+3164, U+FFA0.
const UNSAFE = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}͏ᅟᅠ឴឵᠋-᠏ㅤﾠ]/gu;

/** Replaces invisible or reordering characters with a visible `\u{XXXX}` marker. */
export function visibleText(s: string): string {
  return s.replace(UNSAFE, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`);
}

/** Same as visibleText, for nullable fields. */
export const visibleOrNull = (s: string | null): string | null => (s == null ? s : visibleText(s));
