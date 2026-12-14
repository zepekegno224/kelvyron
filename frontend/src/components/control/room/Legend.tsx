// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { ChevronDown, CircleCheck, CircleDot, CircleSlash, CircleX, Eye, Circle } from 'lucide-react';
import { TONE_COLOR, type Tone } from './tone';

const STATES: { tone: Tone; label: string; icon: typeof Circle; note: string }[] = [
  { tone: 'run', label: 'Running', icon: CircleDot, note: 'pulses' },
  { tone: 'done', label: 'Done', icon: CircleCheck, note: 'solid' },
  { tone: 'hold', label: 'Needs a person', icon: Eye, note: 'double ring' },
  { tone: 'block', label: 'Blocked', icon: CircleSlash, note: 'hatched' },
  { tone: 'fail', label: 'Failed', icon: CircleX, note: 'solid' },
  { tone: 'idle', label: 'Not started', icon: Circle, note: 'dashed' },
];

/** Legend of the canvas: each state has a color, an icon, a word and a line style. Collapsible. */
export function Legend() {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Legend" className="pointer-events-auto relative hidden md:block">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="cr-hud flex h-10 items-center gap-2 px-3 text-[12.5px] text-[var(--cr-muted)] transition-colors hover:text-[var(--cr-text)]">
        <span className="flex -space-x-1" aria-hidden>{STATES.slice(0, 4).map((s) => <span key={s.tone} className="size-2.5 rounded-full ring-2 ring-[#0c1424]" style={{ background: TONE_COLOR[s.tone] }} />)}</span>
        Legend<ChevronDown aria-hidden className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="cr-hud cr-rise absolute bottom-full left-0 mb-2 w-[300px] space-y-3 p-4 text-[12px]">
          <ul aria-label="States" className="grid grid-cols-2 gap-x-3 gap-y-1">
            {STATES.map((s) => (
              <li key={s.tone} className="flex items-center gap-1.5" title={s.note}>
                <s.icon aria-hidden className="size-3.5" color={TONE_COLOR[s.tone]} />
                <span>{s.label}</span>
              </li>
            ))}
          </ul>
          <ul aria-label="Links" className="space-y-1 text-[var(--cr-muted)]">
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-done)" strokeWidth="2" /></svg>Finished hand-off</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-run)" strokeWidth="2" strokeDasharray="8 6" /></svg>Feeding running work</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-idle)" strokeWidth="2" strokeDasharray="4 4" /></svg>Still to come</li>
            <li className="flex items-center gap-2"><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="var(--cr-hold)" strokeWidth="2.5" /></svg>Critical path or blocker chain</li>
          </ul>
          <p className="text-[var(--cr-faint)]">Zoomed out, tasks turn into colored shapes and runs into labeled areas.</p>
        </div>
      )}
    </section>
  );
}
