import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Check, ChevronsUpDown, FolderGit2 } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { visibleText } from '../../utils/visible';
import type { Project } from '../../types/domain';

/**
 * Multi-project: the project the page shows, always visible in the header, and the list of the
 * projects this server knows to switch to another one. Switching goes back to the top of the current
 * section (an id of one project means nothing in another), then every page is rebuilt for the
 * project chosen. Hidden in demo mode (the demo shows every project at once).
 */
export function ProjectSwitcher() {
  const { adapter, setProject } = useRuntime();
  const projects = useResource(selectors.projects);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!adapter.setProject || projects.status !== 'success') return null;
  const list = projects.data;
  const current = list.find((p) => p.current) ?? list.find((p) => p.served) ?? null;
  if (!current) return null;
  const name = visibleText(current.name);

  const choose = (p: Project) => {
    setOpen(false);
    if (p.current) return;
    const section = pathname.split('/').filter(Boolean)[0];
    navigate(section ? `/${section}` : '/');
    setProject(p.served ? null : p.id);
  };

  if (list.length < 2) {
    return <span className="flex min-w-0 items-center gap-1.5 truncate text-muted" title={visibleText(current.root)} data-testid="project-current"><FolderGit2 aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{name}</span></span>;
  }
  return (
    <div className="relative min-w-0" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="project-switcher"
        aria-label={`Project: ${name}. Switch project`} title={visibleText(current.root)}
        className="flex h-7 min-w-0 max-w-[14rem] items-center gap-1.5 rounded-md px-1.5 text-text transition-colors hover:bg-surface-2">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-muted" />
        <span className="truncate font-medium">{name}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-faint" />
      </button>
      {open && (
        <div role="menu" aria-label="Projects" className="anim-pop absolute left-0 top-full z-50 mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] rounded-lg border border-border-strong bg-surface p-1.5 shadow-[var(--shadow-pop)]">
          <p className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-faint">Projects on this runtime</p>
          <div className="max-h-[60vh] overflow-y-auto">
            {list.map((p) => (
              <button key={p.id} type="button" role="menuitemradio" aria-checked={p.current} onClick={() => choose(p)} data-testid="project-option"
                className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-surface-2">
                <Check aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${p.current ? 'text-primary' : 'invisible'}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium">
                    <span className="truncate">{visibleText(p.name)}</span>
                    {p.served && <span className="shrink-0 rounded border border-border px-1 text-[10.5px] font-normal text-faint">served here</span>}
                  </span>
                  <span className="block truncate font-mono text-[11.5px] text-faint">{visibleText(p.root)}</span>
                </span>
              </button>
            ))}
          </div>
          <p className="border-t border-border px-2.5 pb-1 pt-2 text-xs text-faint">Add a project with <code className="font-mono">bootstrap init</code> in its folder.</p>
        </div>
      )}
    </div>
  );
}
