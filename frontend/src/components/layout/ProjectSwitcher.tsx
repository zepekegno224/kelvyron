// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Check, ChevronsUpDown, FolderGit2, LayoutGrid } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { workspacePath } from '../../app/workspace';
import { useProjects } from '../../hooks/useProjects';
import { useProjectNotifications } from '../../hooks/useDesktopNotifications';
import { visibleText } from '../../utils/visible';
import { tr } from '../../i18n';

/**
 * Workspaces: the project these pages show, always visible in the header, and the other projects of
 * the runtime. Each entry is a link to that project's address (app/workspace.ts), at the top of the
 * same section (an id of one project means nothing in another): it opens in this tab, or in a new
 * one with the browser's usual gestures. "All projects" is the list at "/". Not in demo mode.
 */
export function ProjectSwitcher() {
  const { workspaces } = useRuntime();
  const projects = useProjects();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useProjectNotifications(workspaces ? projects.data : undefined);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!workspaces || projects.status !== 'success') return null;
  const list = projects.data;
  const current = list.find((p) => p.current) ?? null;
  if (!current) return null;
  const name = visibleText(current.name);
  // What waits for a person in the other projects: shown on the button, so nothing is missed elsewhere.
  const elsewhere = list.filter((p) => !p.current).reduce((n, p) => n + (p.waiting ?? 0), 0);
  const section = pathname.split('/').filter(Boolean)[0];

  return (
    <div className="relative min-w-0" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="project-switcher"
        aria-label={elsewhere ? tr('Project: {name}. {n} waiting in other projects. Switch project', { name, n: elsewhere }) : tr('Project: {name}. Switch project', { name })} title={visibleText(current.root)}
        className="flex h-7 min-w-0 max-w-[14rem] items-center gap-1.5 rounded-md px-1.5 text-text transition-colors hover:bg-surface-2">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-muted" />
        <span className="truncate font-medium">{name}</span>
        {elsewhere > 0 && <span aria-hidden data-testid="waiting-elsewhere" title={tr('{n} waiting in other projects', { n: elsewhere })} className="shrink-0 rounded bg-warning/15 px-1 text-[10.5px] font-medium text-warning">+{elsewhere}</span>}
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-faint" />
      </button>
      {open && (
        <div role="menu" aria-label={tr('Projects')} className="anim-pop absolute left-0 top-full z-50 mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] rounded-lg border border-border-strong bg-surface p-1.5 shadow-[var(--shadow-pop)]">
          <p className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-faint">{tr('Projects on this runtime')}</p>
          <div className="max-h-[60vh] overflow-y-auto">
            {list.map((p) => (
              <a key={p.id} role="menuitemradio" aria-checked={p.current} href={workspacePath(p.id, section ? `/${section}` : '/')} data-testid="project-option"
                onClick={(e) => { if (p.current) { e.preventDefault(); setOpen(false); } }}
                className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-surface-2">
                <Check aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${p.current ? 'text-primary' : 'invisible'}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium">
                    <span className="truncate">{visibleText(p.name)}</span>
                    {p.served && <span className="shrink-0 rounded border border-border px-1 text-[10.5px] font-normal text-faint">{tr('served here')}</span>}
                    {(p.waiting ?? 0) > 0 && <span className="shrink-0 rounded bg-warning/15 px-1 text-[10.5px] font-normal text-warning">{tr('{n} waiting', { n: p.waiting ?? 0 })}</span>}
                  </span>
                  <span className="block truncate font-mono text-[11.5px] text-faint">{visibleText(p.root)}</span>
                </span>
              </a>
            ))}
          </div>
          <a role="menuitem" href="/" data-testid="all-projects" className="mt-1 flex items-center gap-2 rounded-md border-t border-border px-2.5 py-2 text-[13px] text-muted hover:bg-surface-2 hover:text-text">
            <LayoutGrid aria-hidden className="size-3.5" />{tr('All projects')}
          </a>
          <p className="px-2.5 pb-1 pt-1 text-xs text-faint">{tr('Add a project with')} <code className="font-mono">kelvyron init</code> {tr('in its folder.')}</p>
        </div>
      )}
    </div>
  );
}
