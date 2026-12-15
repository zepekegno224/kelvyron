// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { ChevronDown, CircleCheck, CircleDot, CircleSlash, CircleX, Eye, Circle } from 'lucide-react';
import { TONE_COLOR, type Tone } from './tone';
import { N_, tr } from '../../../i18n';

const STATES: { tone: Tone; label: string; icon: typeof Circle; note: string }[] = [
  { tone: 'run', label: N_('Running'), icon: CircleDot, note: N_('pulses') },
  { tone: 'done', label: N_('Done'), icon: CircleCheck, note: N_('solid') },
  { tone: 'hold', label: N_('Needs a person'), icon: Eye, note: N_('double ring') },
  { tone: 'block', label: N_('Blocked'), icon: CircleSlash, note: N_('hatched') },
  { tone: 'fail', label: N_('Failed'), icon: CircleX, note: N_('solid') },
  { tone: 'idle', label: N_('Not started'), icon: Circle, note: N_('dashed') },
];

/** Legend of the canvas: each state has a color, an icon, a word and a line style. Collapsible. */
export function Legend() {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={tr('Legend')} className="pointer-events-auto relative hidden md:block">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="cr-hud flex h-10 items-center gap-2 px-3 text-[12.5px] text-[var(--cr-muted)] transition-colors hover:text-[var(--cr-text)]">
        <span className="flex -space-x-1" aria-hidden>{STATES.slice(0, 4).map((s) => <span key={s.tone} className="size-2.5 rounded-full ring-2 ring-[var(--surface)]" style={{ background: TONE_COLOR[s.tone] }} />)}</span>
        {tr('Legend')}<ChevronDown aria-hidden className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="cr-hud cr-rise absolute bottom-full left-0 mb-2 w-[300px] space-y-3 p-4 text-[12px]">
          <ul aria-label={tr('States')} className="grid grid-cols-2 gap-x-3 gap-y-1">
            {STATES.map((s) => (
              <li key={s.tone} className="flex items-center gap-1.5" title={tr(s.note)}>
                <s.icon aria-hidden className="size-3.5" color={TONE_COLOR[s.tone]} />
                <span>{tr(s.label)}</span>
              </li>
            ))}
          </ul>
          <ul aria-label={tr('Links')} className="space-y-1 text-[var(--cr-muted)]">
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-done)" strokeWidth="2" /></svg>{tr('Finished hand-off')}</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-run)" strokeWidth="2" strokeDasharray="8 6" /></svg>{tr('Feeding running work')}</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-idle)" strokeWidth="2" strokeDasharray="4 4" /></svg>{tr('Still to come')}</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-hold)" strokeWidth="2.5" /></svg>{tr('Critical path or blocker chain')}</li>
          </ul>
          <p className="text-[var(--cr-faint)]">{tr('Zoomed out, tasks turn into colored shapes and runs into labeled areas.')}</p>
        </div>
      )}
    </section>
  );
}
