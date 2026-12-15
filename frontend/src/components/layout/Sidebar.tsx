// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { attentionFromSummary } from '../../utils/attention';
import { NavLink } from 'react-router-dom';
import { NAV_GROUPS, NAV_GROUP_LABEL, SIDEBAR_ITEMS } from '../../app/navigation';
import { useResource, selectors } from '../../hooks/useResource';
import { BrandLogo, BrandSymbol, PRODUCT_NAME } from './BrandLogo';
import { COMMUNITY, EDITION, LICENSE_ID, SOURCE_URL } from '../../app/source';
import { tr, trn } from '../../i18n';

/**
 * Primary navigation. `compact` (the control room) collapses it to an icon rail on wide screens so
 * the canvas gets the width; labels stay as accessible names and tooltips, and the phone drawer is
 * unchanged.
 */
export function Sidebar({ open, onNavigate, compact = false }: { open: boolean; onNavigate: () => void; compact?: boolean }) {
  const hide = compact ? 'lg:sr-only' : '';
  const status = useResource(selectors.status);
  const attention = useResource(selectors.attention);
  // Exact server total (GET /attention), so the badge never undercounts because of paging.
  const pending = attentionFromSummary(attention.data).approvalsCount;

  return (
    <aside
      id="app-sidebar"
      aria-label={tr('Primary')}
      className={`print:hidden fixed inset-y-0 left-0 z-40 flex w-[232px] shrink-0 flex-col ${compact ? 'lg:w-[60px]' : ''} border-r border-border bg-surface transition-transform duration-200 lg:static lg:translate-x-0 lg:bg-bg ${open ? 'translate-x-0' : '-translate-x-full'}`}
    >
      {/* Full logo; the icon rail (compact, wide screens) shows the symbol alone. The artwork sits a
          little above its box centre (tagline below), hence the small top margin. */}
      <div className="flex h-12 items-center px-4">
        <BrandLogo className={`-ml-1.5 mt-1.5 block h-10 w-40 ${compact ? 'lg:hidden' : ''}`} />
        {compact && <BrandSymbol className="hidden h-[21px] w-7 lg:block" />}
      </div>
      <nav className="flex-1 overflow-y-auto px-2.5 pb-4 pt-2">
        {NAV_GROUPS.map((group) => (
          <div key={group} className="mb-4">
            <p className={`px-2 pb-1 text-[11.5px] font-medium text-faint ${hide}`}>{tr(NAV_GROUP_LABEL[group])}</p>
            <ul className="space-y-px">
              {SIDEBAR_ITEMS.filter((n) => n.group === group).map(({ path, label, icon: Icon }) => (
                <li key={path}>
                  <NavLink
                    to={path}
                    end={path === '/'}
                    onClick={onNavigate}
                    title={compact ? tr(label) : undefined}
                    className={({ isActive }) =>
                      `relative flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors ${isActive ? 'bg-surface-3 font-medium text-text' : 'text-muted hover:bg-surface-2 hover:text-text'}`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && <span aria-hidden className="absolute -left-2.5 top-1.5 bottom-1.5 w-0.5 rounded-r bg-primary" />}
                        <Icon aria-hidden className={`size-4 shrink-0 ${isActive ? 'text-primary' : ''}`} strokeWidth={1.75} />
                        <span className={`flex-1 ${hide}`}>{tr(label)}</span>
                        {path === '/approvals' && pending > 0 && (
                          <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-warning/15 px-1 text-[11px] font-semibold tabular-nums text-warning" title={trn(pending, '{n} approval waiting for a decision', '{n} approvals waiting for a decision')}><span aria-hidden>{pending}</span><span className="sr-only">{tr('{n} waiting', { n: pending })}</span></span>
                        )}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      {/* Runtime status lives in the header; demo mode is signalled by the banner. Only the version stays here. */}
      <div className={`flex items-center justify-between border-t border-border px-4 py-3 text-xs text-faint ${compact ? 'lg:hidden' : ''}`}>
        <span>{tr('{product} runtime', { product: PRODUCT_NAME })}</span>
        <span className="font-mono text-[11px]">{status.status === 'success' ? `v${status.data.version}` : ''}</span>
      </div>
      {/* Edition; in the Community Edition, AGPL-3.0 section 13: the source of the version in use is offered to every user. */}
      <p className={`px-4 pb-3 text-[11px] text-faint ${compact ? 'lg:hidden' : ''}`} data-testid="license-notice">
        {tr(EDITION)}
        {COMMUNITY && <>{' · '}{tr('Free software,')} <span className="font-mono">{LICENSE_ID}</span></>}
        {SOURCE_URL && <>{' · '}<a className="underline hover:text-muted" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{tr('Source code')}</a></>}
      </p>
    </aside>
  );
}
