// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Interface language (src/i18n): every text passed to tr(), trn() or N_() in src/ has a French
// entry with the same {placeholders}, tr() never takes a template literal (this test could not
// read it), French texts never use the em dash, and the language follows the preference, then the
// project language, then the browser.
import { describe, expect, it, afterEach } from 'vitest';
import { FR, resolveLanguage, setLanguageForTests, tr, trn } from '../src/i18n';

// Every source file of src/ as text (the i18n module itself excepted).
const SOURCES = import.meta.glob<string>(['../src/**/*.{ts,tsx}', '!../src/i18n/**'], { query: '?raw', import: 'default', eager: true });
// A quoted string literal whose quote is capture group g (its text is group g + 1).
const str = (g: number) => `(['"])((?:\\\\.|(?!\\${g})[^\\\\\\n])*)\\${g}`;
const unescape = (s: string) => s.replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

function extract() {
  const texts = new Map<string, string>(); const bad: string[] = [];
  for (const [f, code] of Object.entries(SOURCES)) {
    const rel = f.replace('../src/', '');
    for (const m of code.matchAll(new RegExp(String.raw`\b(?:tr|N_)\(\s*${str(1)}`, 'g'))) texts.set(unescape(m[2]), rel);
    for (const m of code.matchAll(new RegExp(String.raw`\btrn\([^,()]*(?:\([^()]*\)[^,()]*)*,\s*${str(1)}\s*,\s*${str(3)}`, 'g'))) { texts.set(unescape(m[2]), rel); texts.set(unescape(m[4]), rel); }
    for (const m of code.matchAll(new RegExp(String.raw`\btrc\(\s*${str(1)}\s*,\s*${str(3)}`, 'g'))) texts.set(`${unescape(m[2])}|${unescape(m[4])}`, rel);
    for (const m of code.matchAll(/\btr\(\s*`/g)) bad.push(`${rel}: tr(\`...\`) at ${m.index}`);
  }
  return { texts, bad };
}

describe('interface language', () => {
  afterEach(() => setLanguageForTests('en'));

  it('every tr(), trn() and N_() text has a French entry with the same placeholders; no template literal in tr()', () => {
    const { texts, bad } = extract();
    expect(texts.size, 'the sources were read').toBeGreaterThan(1000);
    expect(bad).toEqual([]);
    const missing = [...texts].filter(([t]) => !Object.hasOwn(FR, t)).map(([t, f]) => `${f}: ${JSON.stringify(t)}`);
    expect(missing).toEqual([]);
    const mismatched = [...texts.keys()].filter((t) => Object.hasOwn(FR, t) && placeholders(t).join() !== placeholders(FR[t]).join());
    expect(mismatched).toEqual([]);
  });

  it('French texts never use the em dash', () => {
    expect(Object.entries(FR).filter(([, v]) => v.includes('\u2014'))).toEqual([]);
  });

  it('tr and trn: English by default, French when set, placeholders filled, French plural from 2', () => {
    expect(tr('Language')).toBe('Language');
    setLanguageForTests('fr');
    expect(tr('Language')).toBe('Langue');
    expect(tr('A text with no entry')).toBe('A text with no entry');
    expect(trn(1, '{n} x', '{n} xs')).toBe('1 x');
    expect(trn(0, '{n} x', '{n} xs')).toBe('0 x');
    setLanguageForTests('en');
    expect(trn(0, '{n} x', '{n} xs')).toBe('0 xs');
  });

  it('the preference wins, then the project language, then the browser, then English', () => {
    expect(resolveLanguage('fr', 'en')).toBe('fr');
    expect(resolveLanguage('auto', 'fr')).toBe('fr');
    expect(resolveLanguage('auto', null)).toBe('en');
  });
});
