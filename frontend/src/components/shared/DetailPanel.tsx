// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { X } from 'lucide-react';
import { useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModal } from '../../hooks/useModal';
import { tr } from '../../i18n';

/**
 * Modal detail drawer sliding in from the right, rendered in a portal on <body>. While open the
 * rest of the app is inert, Tab cycles inside the drawer, Escape, the close button or a click on
 * the backdrop closes it, and focus returns to the opener.
 */
export function DetailPanel({ title, subtitle, onClose, children, wide = false }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  useModal(layer, onClose, panel);
  return createPortal(
    <div ref={layer} data-modal-layer>
      <div aria-hidden className="anim-fade fixed inset-0 z-40 bg-black/40" onClick={onClose} />
      <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={`anim-drawer fixed inset-y-0 right-0 z-50 flex w-full ${wide ? 'max-w-[50rem]' : 'max-w-[38rem]'} flex-col border-l border-border bg-surface shadow-[var(--shadow-pop)] focus:outline-none`}>
        <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="break-words text-[15px] font-semibold leading-snug">{title}</h2>
            {subtitle && <div className="mt-1 text-xs text-faint">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label={tr('Close details')} className="-mr-1 rounded-md p-1.5 text-muted transition-colors hover:bg-surface-3 hover:text-text">
            <X aria-hidden className="size-4" />
          </button>
        </header>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}
