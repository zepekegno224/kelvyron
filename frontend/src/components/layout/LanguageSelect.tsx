// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Languages } from 'lucide-react';
import { tr, useI18n, type LanguagePreference } from '../../i18n';

/**
 * Compact language choice for the pages outside any project (sign-in, list of projects), whose
 * header has no session menu. Same preference as the session menu, kept in the browser.
 */
export function LanguageSelect() {
  const i18n = useI18n();
  return (
    <label className="flex h-8 items-center gap-1 rounded-md px-1.5 text-muted transition-colors focus-within:text-text hover:bg-surface-2 hover:text-text"
      title={tr('The project language (config "language"), else the browser language')}>
      <Languages aria-hidden className="size-4" />
      <span className="sr-only">{tr('Language')}</span>
      <select data-testid="language-select" value={i18n.preference} onChange={(e) => i18n.setPreference(e.target.value as LanguagePreference)}
        className="cursor-pointer bg-transparent text-[13px] focus:outline-none">
        <option value="auto">{tr('Automatic')}</option>
        <option value="en">English</option>
        <option value="fr">Français</option>
      </select>
    </label>
  );
}
