// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { WORK_KIND_LABEL, attentionFromSummary, workHref } from '../../utils/attention';
import { useDesktopNotifications } from '../../hooks/useDesktopNotifications';
import { CONNECTION_LABEL } from '../../utils/labels';
import { Bell, ChevronRight, LogIn, LogOut, Menu, Monitor, Moon, Search, Sun, UserCircle2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { navItemFor } from '../../app/navigation';
import { useRuntime } from '../../app/providers';
import { useTheme, type ThemePreference } from '../../app/theme';
import { selectors, useResource } from '../../hooks/useResource';
import { StatusBadge } from '../shared/StatusBadge';
import { visibleText } from '../../utils/visible';
import { BrandSymbol, PRODUCT_NAME } from './BrandLogo';
import { ProjectSwitcher } from './ProjectSwitcher';
import { N_, tr, useI18n, type LanguagePreference, type Language } from '../../i18n';
import { ApiAuthError } from '../../services/api/errors';

function useDisclosure() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return { open, setOpen, ref };
}


const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: N_('System'), icon: Monitor },
  { value: 'light', label: N_('Light'), icon: Sun },
  { value: 'dark', label: N_('Dark'), icon: Moon },
];
const LANGUAGES: { value: LanguagePreference; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
];

const ICON_BUTTON = 'relative grid size-8 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text';
const POPOVER = 'anim-pop absolute right-0 top-full z-50 mt-1.5 rounded-lg border border-border-strong bg-surface shadow-[var(--shadow-pop)]';

export function Header({ onMenu, sidebarOpen, onSearch }: { onMenu: () => void; sidebarOpen: boolean; onSearch: () => void }) {
  const { pathname } = useLocation();
  const item = navItemFor(pathname);
  const { adapter, connection, refresh, workspaces } = useRuntime();
  const navigate = useNavigate();
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const theme = useTheme();
  const i18n = useI18n();
  const status = useResource(selectors.status);
  // The runtime answered and refused the session (401): signed out, not unreachable.
  const signedOut = status.status === 'error' && status.error instanceof ApiAuthError;
  // "Automatic" follows the project language (config "language"), read from the runtime status.
  const projectLanguage: Language | null = status.status === 'success' ? status.data.language : null;
  useEffect(() => { if (status.status === 'success') i18n.setProjectLanguage(projectLanguage); }, [status.status, projectLanguage]); // eslint-disable-line react-hooks/exhaustive-deps
  const session = useResource(selectors.session);
  // Complete summary (GET /attention), never a page of /approvals.
  const attention = useResource(selectors.attention);
  const notes = useDisclosure();
  const user = useDisclosure();
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  const { pending, failing, work, approvalsCount, count, label } = attentionFromSummary(attention.data);
  useDesktopNotifications(attention.data);
  const MENU_MAX = 20;
  const subPath = pathname.split('/').filter(Boolean).slice(1);

  return (
    <header className="sticky top-0 z-30 flex print:hidden h-12 shrink-0 items-center gap-2 border-b border-border bg-bg/85 px-3 backdrop-blur-md lg:px-8">
      <button type="button" onClick={onMenu} aria-label={tr('Toggle navigation')} aria-expanded={sidebarOpen} aria-controls="app-sidebar" className={`${ICON_BUTTON} lg:hidden`}>
        <Menu aria-hidden className="size-4.5" />
      </button>
      <nav aria-label={tr('Breadcrumb')} className="min-w-0 flex-1 text-[13px]">
        <ol className="flex min-w-0 items-center gap-1.5">
          {/* Product root: the name from sm up, the symbol alone on phones (one of the two is displayed).
              In a workspace it leads to the list of every project (outside this workspace's pages). */}
          <li className="flex shrink-0 items-center text-faint">
            {workspaces ? (
              <a href="/" title={tr('All projects')} data-testid="product-root" className="flex items-center transition-colors hover:text-text">
                <BrandSymbol className="block h-[18px] w-6 sm:hidden" />
                <span className="hidden sm:inline">{PRODUCT_NAME}</span>
              </a>
            ) : (
              <Link to="/" className="flex items-center transition-colors hover:text-text">
                <BrandSymbol className="block h-[18px] w-6 sm:hidden" />
                <span className="hidden sm:inline">{PRODUCT_NAME}</span>
              </Link>
            )}
          </li>
          {/* Workspaces: the project shown, and the other projects (not in demo mode). */}
          {workspaces && (
            <li className="flex min-w-0 shrink items-center gap-1.5">
              <ChevronRight aria-hidden className="hidden size-3.5 text-faint/70 sm:block" />
              <ProjectSwitcher />
            </li>
          )}
          {/* The section name is short and kept whole from sm up; the id after it is shortened first. */}
          <li className="flex min-w-0 items-center gap-1.5 sm:shrink-0">
            <ChevronRight aria-hidden className="hidden size-3.5 shrink-0 text-faint/70 sm:block" />
            <Link to={item.path} aria-current={subPath.length ? undefined : 'page'} className={`truncate ${subPath.length ? 'text-faint transition-colors hover:text-text' : 'font-medium text-text'}`}>{tr(item.label)}</Link>
          </li>
          {subPath.map((c) => (
            <li key={c} className="flex min-w-0 items-center gap-1.5">
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint/70" />
              <span aria-current="page" className="truncate font-mono text-[12px] text-text">{c}</span>
            </li>
          ))}
        </ol>
      </nav>

      <button type="button" onClick={onSearch} aria-label={tr('Search and jump to')} aria-keyshortcuts="Meta+K Control+K"
        className="flex h-8 items-center gap-2 rounded-md border border-border bg-surface-2/60 pl-2.5 pr-1.5 text-[13px] text-faint transition-colors hover:border-border-strong hover:text-muted sm:w-56 lg:w-44 xl:w-64">
        <Search aria-hidden className="size-3.5" />
        <span className="hidden min-w-0 flex-1 truncate text-left sm:block">{tr('Search or jump to')}</span>
        <kbd className="hidden rounded border border-border bg-surface px-1.5 font-mono text-[10.5px] leading-[18px] sm:block">{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      {adapter.mode !== 'demo' && (() => {
        // Below md the badges do not fit: one dot carries the same runtime status (demo mode has the banner).
        const online = status.status === 'success' && status.data.available;
        const offline = status.status === 'success' && !status.data.available;
        const label = online ? tr('Runtime online, {connection}', { connection: tr(CONNECTION_LABEL[connection]).toLowerCase() }) : offline ? tr('Runtime offline') : status.status === 'loading' ? tr('Runtime checking') : signedOut ? tr('Signed out') : tr('Runtime unreachable');
        return <span role="img" aria-label={label} title={label}
          className={`size-2 shrink-0 rounded-full md:hidden ${online ? 'bg-success' : offline ? 'bg-danger' : 'border border-dashed border-muted'}`} />;
      })()}
      <div className="hidden items-center gap-1.5 md:flex" aria-label={tr('Runtime health')}>
        {adapter.mode === 'demo' ? (
          <StatusBadge status="DEMO" tone="warning" label={tr('Demo runtime')} />
        ) : (
          <>
            {status.status === 'success' ? (
              <StatusBadge status={status.data.available ? 'AVAILABLE' : 'UNAVAILABLE'} label={status.data.available ? tr('Runtime online') : tr('Runtime offline')} />
            ) : <StatusBadge status="UNKNOWN" label={status.status === 'loading' ? tr('Runtime checking') : signedOut ? tr('Signed out') : tr('Runtime unreachable')} />}
            {/* Signed out, the live stream cannot open: no "Reconnecting" next to "Signed out". */}
            {!signedOut && <StatusBadge status={connection === 'open' ? 'AVAILABLE' : 'UNKNOWN'} label={tr(CONNECTION_LABEL[connection])} />}
          </>
        )}
      </div>

      <div className="relative" ref={notes.ref}>
        <button type="button" onClick={() => notes.setOpen(!notes.open)} aria-expanded={notes.open} aria-haspopup="true" aria-label={tr('Notifications: {label}', { label })} title={label} className={ICON_BUTTON}>
          <Bell aria-hidden className="size-4" />
          {count > 0 && <span aria-hidden className="absolute right-1 top-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-warning px-0.5 text-[9.5px] font-bold tabular-nums text-bg">{count}</span>}
        </button>
        {notes.open && (
          <div role="menu" className={`${POPOVER} w-80 p-1.5`}>
            <p className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-faint">{tr('Needs attention')}{count > 0 && <span className="font-normal">: {label}</span>}</p>
            {attention.status === 'error' && <p className="px-2.5 py-2 text-[13px] text-muted">{tr('What needs attention could not be read.')}</p>}
            {attention.status === 'success' && count === 0 && <p className="px-2.5 py-2 text-[13px] text-muted">{tr('Nothing needs attention.')}</p>}
            {pending.slice(0, MENU_MAX).map((a) => (
              <Link role="menuitem" key={a.id} to={`/approvals?id=${encodeURIComponent(a.id)}`} onClick={() => notes.setOpen(false)} className="block rounded-md px-2.5 py-2 hover:bg-surface-2">
                <span className="flex items-center gap-2"><StatusBadge status={a.class} /><span className="font-mono text-[12.5px]">{a.action}</span></span>
                <span className="mt-0.5 block truncate font-mono text-[11.5px] text-faint">{a.target}</span>
              </Link>
            ))}
            {approvalsCount > MENU_MAX && (
              <Link role="menuitem" to="/approvals" onClick={() => notes.setOpen(false)} className="block rounded-md px-2.5 py-2 text-[13px] text-primary hover:bg-surface-2">
                {tr('See all {n} waiting approvals', { n: approvalsCount })}
              </Link>
            )}
            {work.slice(0, MENU_MAX).map((w) => {
              const href = workHref(w) ?? '/';
              return (
                <Link role="menuitem" key={`${w.kind}:${w.taskId ?? w.runId ?? w.reason}`} to={href} onClick={() => notes.setOpen(false)} className="block rounded-md px-2.5 py-2 hover:bg-surface-2">
                  <span className="block text-[12.5px] font-medium text-warning">{tr(WORK_KIND_LABEL[w.kind])}</span>
                  <span className="mt-0.5 block truncate text-[12.5px]">{w.title ?? w.taskId ?? w.runId}</span>
                </Link>
              );
            })}
            {work.length > 0 && <Link role="menuitem" to="/?tab=needs" onClick={() => notes.setOpen(false)} className="block rounded-md px-2.5 py-2 text-[13px] text-primary hover:bg-surface-2">{tr('See what waits for you on Home')}</Link>}
            {failing.map((c) => (
              <Link role="menuitem" key={c.id} to="/security" onClick={() => notes.setOpen(false)} className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] hover:bg-surface-2">
                <StatusBadge status="FAIL" /> <span>{c.name}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="relative" ref={user.ref}>
        <button type="button" onClick={() => user.setOpen(!user.open)} aria-expanded={user.open} aria-haspopup="true" aria-label={tr('Session')} className={ICON_BUTTON}>
          <UserCircle2 aria-hidden className="size-4.5" />
        </button>
        {user.open && (
          <div className={`${POPOVER} w-72 text-[13px]`}>
            <div className="space-y-1.5 p-3.5">
              <p className="font-medium">{tr('Session')}</p>
              {session.status === 'success' && session.data.kind === 'human' ? (
                <>
                  <p className="text-muted">{tr('Signed in as')} <span className="text-text">{visibleText(session.data.principal ?? 'owner')}</span> {session.data.method === 'totp' ? tr('with a one-time code.') : tr('with a passkey.')}</p>
                  <button type="button" className="flex items-center gap-1.5 text-primary hover:underline"
                    onClick={() => { setSignOutError(null); adapter.signOut().then(() => { user.setOpen(false); refresh(); navigate('/login'); }, () => setSignOutError(tr('Sign out failed; the session ends by itself after 15 idle minutes.'))); }}>
                    <LogOut aria-hidden className="size-3.5" />{tr('Sign out')}
                  </button>
                  {signOutError && <p role="alert" className="text-xs text-danger">{signOutError}</p>}
                </>
              ) : (
                <>
                  <p className="text-muted">
                    {adapter.mode === 'demo' ? tr('Demo mode has no session.') : session.status === 'success' && session.data.kind === 'token' ? tr('Viewing with the read-only local token: nothing can be decided or started.') : session.status === 'error' ? tr('Not signed in, or the runtime API did not answer.') : tr('Not signed in.')}
                  </p>
                  {adapter.mode === 'live' && (
                    <Link to={`/login?next=${encodeURIComponent(pathname)}`} onClick={() => user.setOpen(false)} className="flex items-center gap-1.5 text-primary hover:underline"><LogIn aria-hidden className="size-3.5" />{tr('Sign in')}</Link>
                  )}
                </>
              )}
              <p className="text-xs text-faint">{tr('Sign-in uses passkeys checked by the runtime. The page never stores credentials; the session cookie is HttpOnly.')}</p>
            </div>
            <div className="border-t border-border p-3.5">
              <p id="theme-label" className="mb-2 text-xs text-faint">{tr('Theme')}</p>
              <div role="radiogroup" aria-labelledby="theme-label" className="grid grid-cols-3 gap-0.5 rounded-md bg-surface-2 p-0.5">
                {THEMES.map((t) => (
                  <button key={t.value} type="button" role="radio" aria-checked={theme.preference === t.value} onClick={() => theme.setPreference(t.value)}
                    className={`flex h-7 items-center justify-center gap-1.5 rounded-[5px] text-xs transition-colors ${theme.preference === t.value ? 'bg-surface text-text shadow-[0_0_0_1px_var(--border-strong)]' : 'text-muted hover:text-text'}`}>
                    <t.icon aria-hidden className="size-3.5" />{tr(t.label)}
                  </button>
                ))}
              </div>
              <p id="language-label" className="mb-2 mt-3 text-xs text-faint">{tr('Language')}</p>
              <div role="radiogroup" aria-labelledby="language-label" data-testid="language-choice" className="grid grid-cols-3 gap-0.5 rounded-md bg-surface-2 p-0.5">
                {LANGUAGES.map((l) => (
                  <button key={l.value} type="button" role="radio" aria-checked={i18n.preference === l.value} onClick={() => i18n.setPreference(l.value)}
                    title={l.value === 'auto' ? tr('The project language (config "language"), else the browser language') : undefined}
                    className={`flex h-7 items-center justify-center rounded-[5px] text-xs transition-colors ${i18n.preference === l.value ? 'bg-surface text-text shadow-[0_0_0_1px_var(--border-strong)]' : 'text-muted hover:text-text'}`}>
                    {l.value === 'auto' ? tr('Automatic') : l.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
