import { attentionFromSummary } from '../../utils/attention';
import { NavLink } from 'react-router-dom';
import { NAV_GROUPS, SIDEBAR_ITEMS } from '../../app/navigation';
import { useResource, selectors } from '../../hooks/useResource';

/** Orchestration mark: one source node fanning out to two branches. Same drawing as public/favicon.svg. */
function Mark() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-5">
      <rect x="1" y="1" width="22" height="22" rx="6" className="fill-primary-strong" />
      <g fill="none" stroke="white" strokeWidth="1.6" strokeLinecap="round">
        <path d="M9 12h1.6c2.6 0 2.4-5 5-5" />
        <path d="M10.6 12c2.6 0 2.4 5 5 5" />
      </g>
      <circle cx="7" cy="12" r="2.2" fill="white" />
      <circle cx="17" cy="7" r="1.9" fill="none" stroke="white" strokeWidth="1.6" />
      <circle cx="17" cy="17" r="1.9" fill="none" stroke="white" strokeWidth="1.6" />
    </svg>
  );
}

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
  const pending = attentionFromSummary(attention.data).count - (attention.data?.failedTotal ?? 0);

  return (
    <aside
      id="app-sidebar"
      aria-label="Primary"
      className={`print:hidden fixed inset-y-0 left-0 z-40 flex w-[232px] shrink-0 flex-col ${compact ? 'lg:w-[60px]' : ''} border-r border-border bg-surface transition-transform duration-200 lg:static lg:translate-x-0 lg:bg-bg ${open ? 'translate-x-0' : '-translate-x-full'}`}
    >
      <div className="flex h-12 items-center gap-2.5 px-4">
        <Mark />
        <p className={`text-[13.5px] font-semibold tracking-[-0.01em] ${hide}`}>Bootstrap <span className="font-normal text-faint">Orchestrator</span></p>
      </div>
      <nav className="flex-1 overflow-y-auto px-2.5 pb-4 pt-2">
        {NAV_GROUPS.map((group) => (
          <div key={group} className="mb-4">
            <p className={`px-2 pb-1 text-[11.5px] font-medium text-faint ${hide}`}>{group}</p>
            <ul className="space-y-px">
              {SIDEBAR_ITEMS.filter((n) => n.group === group).map(({ path, label, icon: Icon }) => (
                <li key={path}>
                  <NavLink
                    to={path}
                    end={path === '/'}
                    onClick={onNavigate}
                    title={compact ? label : undefined}
                    className={({ isActive }) =>
                      `relative flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors ${isActive ? 'bg-surface-3 font-medium text-text' : 'text-muted hover:bg-surface-2 hover:text-text'}`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && <span aria-hidden className="absolute -left-2.5 top-1.5 bottom-1.5 w-0.5 rounded-r bg-primary" />}
                        <Icon aria-hidden className={`size-4 shrink-0 ${isActive ? 'text-primary' : ''}`} strokeWidth={1.75} />
                        <span className={`flex-1 ${hide}`}>{label}</span>
                        {path === '/approvals' && pending > 0 && (
                          <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-warning/15 px-1 text-[11px] font-semibold tabular-nums text-warning" title={`${pending} ${pending === 1 ? 'approval' : 'approvals'} waiting for a decision`}><span aria-hidden>{pending}</span><span className="sr-only">{pending} waiting</span></span>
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
        <span>Bootstrap Runtime</span>
        <span className="font-mono text-[11px]">{status.status === 'success' ? `v${status.data.version}` : ''}</span>
      </div>
    </aside>
  );
}
