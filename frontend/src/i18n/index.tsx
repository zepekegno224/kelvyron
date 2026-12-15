// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Interface language (English or French). The English text is the key: tr('Approvals') is the
// English text itself, or its French entry from src/i18n/fr/*.ts. A text without a French entry
// shows in English (tests/i18n-coverage.test.ts lists every tr() text of src/ and requires one).
//
// Rules for callers:
// - Write the English text as a plain string literal in tr() or trn() (no template): the coverage
//   test reads it from the source. Values go in {placeholders}: tr('{n} failed', { n }).
// - Text in a module-level constant stays English, marked N_('Draft') so that the coverage test
//   finds it, and is translated where it is shown: tr(LABELS[status]). Module-level code runs once,
//   before the language is known.
// - The same English word with two meanings ("Run", noun or verb) takes a context: trc('verb', 'Run'),
//   whose French entry is the key "verb|Run".
// - Data from the runtime (task titles, objectives, reasons written by agents) is never passed to
//   tr(): it is shown as written, in the project language when one is set.
//
// The preference (auto, en, fr) is kept in localStorage; auto follows the project language
// (config "language", from GET /runtime/status), else the browser language, else English.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Language = 'en' | 'fr';
export type LanguagePreference = 'auto' | Language;
export const LANGUAGE_STORAGE_KEY = 'kelvyron.language';

const modules = import.meta.glob<{ default: Record<string, string> }>('./fr/*.ts', { eager: true });
/** Every French entry, merged from src/i18n/fr/*.ts (one file per area of the interface). */
export const FR: Readonly<Record<string, string>> = Object.freeze(Object.assign({}, ...Object.values(modules).map((m) => m.default)));

let current: Language = 'en';
/** The language of the interface now (for code outside React components, such as formatters). */
export const getLanguage = (): Language => current;
/** Locale for Intl and toLocaleString. */
export const locale = (): string => (current === 'fr' ? 'fr-FR' : 'en-US');

const fill = (s: string, vars?: Record<string, string | number>): string =>
  (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? String(vars[k]) : m)) : s);

/** Marks an English text kept in a constant, translated later with tr(constant). Returns it unchanged. */
export const N_ = (text: string): string => text;

/** Translates an English interface text. */
export function tr(text: string, vars?: Record<string, string | number>): string {
  return fill(current === 'fr' ? (Object.hasOwn(FR, text) ? FR[text] : text) : text, vars);
}
/**
 * A text whose French depends on where it is used, when the same English word has two meanings
 * ("Run" the noun and the verb): its French entry is under "context|text". English: the text.
 */
export function trc(context: string, text: string, vars?: Record<string, string | number>): string {
  const key = `${context}|${text}`;
  return fill(current === 'fr' && Object.hasOwn(FR, key) ? FR[key] : current === 'fr' ? tr(text) : text, vars);
}
/** Singular or plural by n (French: 0 and 1 are singular). {n} is filled in. */
export function trn(n: number, one: string, other: string, vars?: Record<string, string | number>): string {
  const singular = current === 'fr' ? Math.abs(n) < 2 : n === 1;
  return tr(singular ? one : other, { n, ...vars });
}

function readPreference(): LanguagePreference {
  try { const v = window.localStorage.getItem(LANGUAGE_STORAGE_KEY); return v === 'en' || v === 'fr' || v === 'auto' ? v : 'auto'; } catch { return 'auto'; }
}
function browserLanguage(): Language | null {
  const l = typeof navigator !== 'undefined' ? String(navigator.language ?? '') : '';
  return /^fr\b/i.test(l) ? 'fr' : null;
}
export function resolveLanguage(preference: LanguagePreference, project: Language | null): Language {
  return preference !== 'auto' ? preference : project ?? browserLanguage() ?? 'en';
}

interface I18nContextValue { language: Language; preference: LanguagePreference; setPreference: (p: LanguagePreference) => void; setProjectLanguage: (l: Language | null) => void }
const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPref] = useState<LanguagePreference>(readPreference);
  const [project, setProject] = useState<Language | null>(null);
  const language = resolveLanguage(preference, project);
  // Set during render, before the children render, so every tr() of this render uses it.
  current = language;
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  const value = useMemo(() => ({
    language, preference,
    setPreference: (p: LanguagePreference) => { setPref(p); try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, p); } catch { /* keep in memory */ } },
    setProjectLanguage: (l: Language | null) => setProject(l),
  }), [language, preference]);
  // A new language remounts the tree, so that memoized parts are rendered again in it.
  return <I18nContext.Provider value={value}><LanguageScope key={language}>{children}</LanguageScope></I18nContext.Provider>;
}
function LanguageScope({ children }: { children: ReactNode }) { return <>{children}</>; }

const FALLBACK: I18nContextValue = { language: 'en', preference: 'auto', setPreference: () => {}, setProjectLanguage: () => {} };
/** The language and its setter. Outside I18nProvider (component tests): English, no-op setters. */
export function useI18n(): I18nContextValue { return useContext(I18nContext) ?? FALLBACK; }

/** Test helper: sets the language without the provider. */
export function setLanguageForTests(l: Language): void { current = l; }
