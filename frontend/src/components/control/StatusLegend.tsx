// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import { CircleHelp } from 'lucide-react';

/** One overflow menu for what is not needed all the time: purpose, keyboard shortcuts, the full run list. */
export function HelpMenu() {
  return (
    <details className="cc-help relative">
      <summary aria-label="Help and keyboard shortcuts" title="Help and keys"
        className="grid size-8 cursor-pointer list-none place-items-center rounded-md text-[var(--cr-muted)] hover:bg-white/5 hover:text-[var(--cr-text)]">
        <CircleHelp aria-hidden className="size-4" />
      </summary>
      <div className="anim-pop absolute right-0 z-40 mt-2 w-[330px] space-y-4 rounded-lg bg-surface p-4 text-[13px] shadow-[var(--shadow-pop)]">
        <p className="text-muted">Supervise work from plan to result on one canvas. Read only: the runtime CLI makes changes.</p>
        <dl aria-label="Keyboard shortcuts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          <dt><kbd className="font-mono">1</kbd> to <kbd className="font-mono">4</kbd></dt><dd className="text-muted">Switch facet</dd>
          <dt><kbd className="font-mono">/</kbd></dt><dd className="text-muted">Search runs, tasks, agents</dd>
          <dt><kbd className="font-mono">L</kbd></dt><dd className="text-muted">Open or close the lists</dd>
          <dt><kbd className="font-mono">T</kbd></dt><dd className="text-muted">Text view of the canvas</dd>
          <dt>Arrows</dt><dd className="text-muted">Pan the canvas (on a graph task: follow links)</dd>
          <dt><kbd className="font-mono">+</kbd> <kbd className="font-mono">-</kbd> <kbd className="font-mono">0</kbd></dt><dd className="text-muted">Zoom in, out, fit</dd>
          <dt><kbd className="font-mono">F</kbd></dt><dd className="text-muted">Focus the graph on a task</dd>
          <dt><kbd className="font-mono">Esc</kbd></dt><dd className="text-muted">Close the open panel, then clear the selection, then the run</dd>
        </dl>
        <p><Link to="/workflows" className="text-xs text-primary underline-offset-2 hover:underline">All workflow runs, with search and filters</Link></p>
      </div>
    </details>
  );
}
