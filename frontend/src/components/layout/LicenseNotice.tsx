// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { COMMUNITY, EDITION, LICENSE_ID, SOURCE_URL } from '../../app/source';
import { tr } from '../../i18n';

/**
 * Edition; in the Community Edition, AGPL-3.0 section 13: the source of the version in use is offered
 * to every user. Shown in the project sidebar and at the foot of the pages outside any project (the
 * list of projects and the sign-in page), so it is visible without a session.
 */
export function LicenseNotice({ className = '' }: { className?: string }) {
  return (
    <p className={`text-[11px] text-faint ${className}`} data-testid="license-notice">
      {tr(EDITION)}
      {COMMUNITY && <>{' · '}{tr('Free software,')} <span className="font-mono">{LICENSE_ID}</span></>}
      {SOURCE_URL && <>{' · '}<a className="underline hover:text-muted" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{tr('Source code')}</a></>}
    </p>
  );
}
