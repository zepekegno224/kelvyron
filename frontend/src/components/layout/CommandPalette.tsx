// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Bot, CornerDownLeft, FolderKanban, GitBranch, ListChecks, Search, Stamp, type LucideIcon } from 'lucide-react';
import { runHref } from '../control/trace';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useModal } from '../../hooks/useModal';
import { NAV_ITEMS } from '../../app/navigation';
import { selectors, useResource } from '../../hooks/useResource';
import { matches } from '../../utils/format';
import { N_, tr } from '../../i18n';
import { useRuntime } from '../../app/providers';
import { PROJECT_ID_RE, pageNavigation, workspacePath } from '../../app/workspace';

interface Command { id: string; /** English group name (logic and grouping); shown with tr(). */ group: string; label: string; hint?: string; to: string; icon: LucideIcon; /** Another project: a page load of its own address, not a route of this one. */ external?: boolean }

const PER_GROUP = 6;

/**
 * Command palette: jump to a page or to any loaded entity (project, workflow run, task, agent,
 * approval). Only data the adapter actually returned is listed. Opened with Cmd/Ctrl+K.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useModal(layer, onClose, input);
  const projects = useResource(selectors.projects);
  const { workspaces } = useRuntime();
  const workflows = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const agents = useResource(selectors.agents);
  const approvals = useResource(selectors.approvals);

  const commands = useMemo(() => {
    const pages: Command[] = NAV_ITEMS.filter((n) => !n.parameterized).map((n) => ({ id: `page:${n.path}`, group: N_('Pages'), label: tr(n.label), hint: tr(n.description), to: n.path, icon: n.icon }));
    const entities: Command[] = [
      ...(workflows.data ?? []).map((r) => ({ id: `wf:${r.id}`, group: N_('Workflow runs'), label: r.name, hint: r.id, to: runHref(r.id), icon: GitBranch })),
      ...(tasks.data ?? []).map((t) => ({ id: `task:${t.id}`, group: N_('Tasks'), label: t.title, hint: t.id, to: `/tasks?id=${encodeURIComponent(t.id)}`, icon: ListChecks })),
      ...(approvals.data ?? []).map((a) => ({ id: `apr:${a.id}`, group: N_('Approvals'), label: `${a.action} ${a.target}`, hint: a.status === 'PENDING' ? tr('Pending') : a.id, to: `/approvals?id=${encodeURIComponent(a.id)}`, icon: Stamp })),
      // Another project opens at its own address (workspaces); there is no projects page inside a project.
      ...(workspaces ? (projects.data ?? []).filter((p) => !p.current && PROJECT_ID_RE.test(p.id)) : []).map((p) => ({ id: `prj:${p.id}`, group: N_('Projects'), label: p.name, hint: p.id, to: workspacePath(p.id), icon: FolderKanban, external: true })),
      ...(agents.data ?? []).map((a) => ({ id: `agent:${a.id}`, group: N_('Agents'), label: a.name, hint: a.id, to: `/agents?id=${encodeURIComponent(a.id)}`, icon: Bot })),
    ];
    const q = query.trim();
    const hit = (c: Command) => matches(q, c.label, c.hint);
    const out: Command[] = pages.filter(hit);
    if (!q) return out;
    const groups = new Map<string, Command[]>();
    for (const c of entities.filter(hit)) {
      const g = groups.get(c.group) ?? [];
      if (g.length < PER_GROUP) g.push(c);
      groups.set(c.group, g);
    }
    return [...out, ...[...groups.values()].flat()];
  }, [query, workspaces, projects.data, workflows.data, tasks.data, agents.data, approvals.data]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const go = (c: Command | undefined) => { if (!c) return; onClose(); if (c.external) pageNavigation.assign(c.to); else navigate(c.to); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(commands.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(commands[active]); }
  };

  let lastGroup = '';
  return createPortal(
    <div ref={layer} data-command-palette data-modal-layer className="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[12vh]">
      <div aria-hidden className="anim-fade absolute inset-0 bg-black/40" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={tr('Command palette')} onKeyDown={onKey}
        className="anim-pop relative w-full max-w-xl overflow-hidden rounded-xl border border-border-strong bg-surface shadow-[var(--shadow-pop)]">
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search aria-hidden className="size-4 text-faint" />
          <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} maxLength={200}
            role="combobox" aria-expanded="true" aria-controls="command-list" aria-label={tr('Search pages and records')}
            aria-activedescendant={commands[active] ? `cmd-${active}` : undefined}
            placeholder={tr('Search pages, runs, tasks, approvals')}
            className="h-12 flex-1 bg-transparent text-[14px] text-text placeholder:text-faint focus:outline-none" />
          <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-[10.5px] text-faint">Esc</kbd>
        </div>
        <ul ref={list} id="command-list" role="listbox" aria-label={tr('Results')} className="max-h-[min(60vh,420px)] overflow-y-auto p-1.5">
          {commands.length === 0 && <li className="px-3 py-8 text-center text-[13px] text-muted">{tr('Nothing matches "{query}" in the loaded data.', { query })}</li>}
          {commands.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <li key={c.id} role="presentation">
                {header && <p role="presentation" className="px-2.5 pb-1 pt-2.5 text-[11.5px] font-medium text-faint">{tr(header)}</p>}
                <div id={`cmd-${i}`} data-index={i} role="option" aria-selected={i === active}
                  onMouseMove={() => setActive(i)} onClick={() => go(c)}
                  className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] ${i === active ? 'bg-surface-3 text-text' : 'text-muted'}`}>
                  <c.icon aria-hidden className="size-4 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1 truncate text-text">{c.label}</span>
                  {c.hint && <span className={`max-w-[45%] truncate text-xs text-faint ${c.group === 'Pages' ? '' : 'font-mono text-[11.5px]'}`}>{c.hint}</span>}
                  {i === active && <CornerDownLeft aria-hidden className="size-3.5 shrink-0 text-faint" />}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-[11.5px] text-faint">
          <span><kbd className="font-mono">{tr('Up')}</kbd> <kbd className="font-mono">{tr('Down')}</kbd> {tr('to move')}</span>
          <span><kbd className="font-mono">{tr('Enter')}</kbd> {tr('to open')}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function isPaletteShortcut(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
}
