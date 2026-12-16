// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { List, PanelRightOpen, Search, Text } from 'lucide-react';
import { FacetTrack, FACET_PANEL_ID, facetTabId } from '../components/control/FacetTrack';
import { SelectionThread } from '../components/control/SelectionThread';
import { ControlSearch, type SearchPick } from '../components/control/ControlSearch';
import { HelpMenu } from '../components/control/StatusLegend';
import { RunPicker } from '../components/control/RunPicker';
import { Inspector, inspectorSubject } from '../components/control/Inspector';
import { LatestEvents } from '../components/control/LatestEvents';
import { ProcessFacet } from '../components/control/facets/ProcessFacet';
import { DependenciesFacet } from '../components/control/facets/DependenciesFacet';
import { ExecutionFacet } from '../components/control/facets/ExecutionFacet';
import { DeliverablesFacet } from '../components/control/facets/DeliverablesFacet';
import { KpiChips } from '../components/control/room/Kpis';
import { Legend } from '../components/control/room/Legend';
import { RoomContext, useReducedMotion, type RoomState } from '../components/control/room/RoomUi';
import type { Insets } from '../components/control/room/context';
import { N_, tr } from '../i18n';
import { FACETS, useControlNav, useFacet, useTrace, type FacetKey, type Trace } from '../components/control/trace';

const BODY: Record<FacetKey, () => React.JSX.Element> = {
  process: ProcessFacet, dependencies: DependenciesFacet, execution: ExecutionFacet, deliverables: DeliverablesFacet,
};
/** Name of the lists sheet of each facet (left slide-over). */
const LISTS: Record<FacetKey, string> = { process: N_('Run details'), dependencies: N_('Waves and blockers'), execution: N_('Execution queue'), deliverables: N_('Deliverables index') };
const HUD_BTN = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)] aria-pressed:bg-[var(--cr-accent)]/15 aria-pressed:text-[var(--cr-text)] aria-expanded:bg-[var(--cr-accent)]/15 aria-expanded:text-[var(--cr-text)]';

/** True when a key press belongs to a field or a widget that handles its own keys. */
function typingIn(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}

/**
 * Control room shortcuts: 1 to 4 switch facet, / focuses the search, L toggles the lists sheet,
 * T the text view, Esc closes the topmost panel then clears the selection (see escapeSelection).
 * Ignored while typing, with a modifier, inside an open dialog or menu, or when a widget already
 * handled the key. Canvas keys (arrows, + - 0) belong to the canvas itself.
 */
export function useControlKeys(handlers: { onFacet: (f: FacetKey) => void; onSearch: () => void; onEscape: () => void; onLists?: () => void; onText?: () => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= FACETS.length) { e.preventDefault(); ref.current.onFacet(FACETS[n - 1].key); }
      else if (e.key === '/') { e.preventDefault(); ref.current.onSearch(); }
      else if (e.key === 'l' || e.key === 'L') { e.preventDefault(); ref.current.onLists?.(); }
      else if (e.key === 't' || e.key === 'T') { e.preventDefault(); ref.current.onText?.(); }
      else if (e.key === 'Escape') ref.current.onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Next selection after Esc (once no panel is open): drop the detail first, then the run scope. */
export function escapeSelection(trace: Trace): Partial<Record<keyof Trace, null>> | null {
  if (trace.task || trace.agent || trace.mission || trace.deliverable) return { task: null, agent: null, mission: null, deliverable: null };
  if (trace.run) return { run: null };
  return null;
}

/** Height of the HUD when it cannot be measured (tests, first paint). */
const HUD_FALLBACK = 136;
/** Size of the room when it cannot be measured (tests, first paint). */
const ROOM_FALLBACK = { w: 1200, h: 720 };
// The inspector sheet is wider on a wide room, so its text (task details, deliverable content,
// commands) is not squeezed into a narrow column; the canvas keeps at least about 560 px.
const SHEET_W = 440; const SHEET_W_WIDE = 640; const WIDE_ROOM = 1200; const LISTS_W = 400; const EDGE = 12;
const sheetWidth = (roomW: number) => (roomW >= WIDE_ROOM ? SHEET_W_WIDE : SHEET_W);

/**
 * Control room: the current facet's visual fills the screen as a pan and zoom canvas (process map,
 * dependency graph, live execution, deliverables in place). One glass HUD sits on top: title,
 * facet switcher, key figures, run scope, search, lists, text view and help on its first row; the
 * facet's context line (what the canvas shows, scope, alerts, gaps) and the selection on its
 * second. Legend and event ticker run along the bottom, zoom and minimap bottom right. Details
 * slide over from the right (inspector) and lists from the left; both are closed by default, the
 * inspector opens on a new selection, Esc closes. The camera fits into the area the overlays leave
 * free and moves to the selection. Follows the app theme (light or dark). Read only.
 */
export function ControlCenterPage() {
  const [trace, update] = useTrace();
  const [facet, setFacet] = useFacet();
  const go = useControlNav();
  const search = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(false);
  const [lists, setLists] = useState(false);
  const [textView, setTextView] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const hud = useRef<HTMLDivElement>(null);
  const roomEl = useRef<HTMLDivElement>(null);
  const [hudH, setHudH] = useState(HUD_FALLBACK);
  const [roomSize, setRoomSize] = useState(ROOM_FALLBACK);
  const reduced = useReducedMotion();
  const subject = inspectorSubject(trace);
  const subjectKey = subject ? `${subject}:${trace[subject]}` : '';
  // The inspector opens on each new selection and can be closed without losing it.
  const [drawer, setDrawer] = useState(!!subject);
  useEffect(() => { setDrawer(!!subjectKey); }, [subjectKey]);
  // Lists belong to a facet: switching facet closes them.
  useEffect(() => { setLists(false); }, [facet]);
  // The HUD wraps on narrow screens and grows with the context line: measure it, so the canvas,
  // the sheets and the camera stay clear of it (no overlap, no layout shift of the scene).
  useLayoutEffect(() => {
    const el = hud.current;
    if (!el) return;
    const measure = () => setHudH(el.offsetHeight || HUD_FALLBACK);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = roomEl.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth || ROOM_FALLBACK.w; const h = el.clientHeight || ROOM_FALLBACK.h;
      setRoomSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const hasSelection = Object.keys(trace).length > 0;
  const drawerOpen = drawer && !!subject;
  const insets = useMemo<Insets>(() => ({
    top: EDGE + hudH + 24, bottom: 88,
    right: drawerOpen ? sheetWidth(roomSize.w) + EDGE * 2 + 16 : 24,
    left: lists ? LISTS_W + EDGE * 2 + 16 : 24,
  }), [hudH, drawerOpen, lists, roomSize.w]);
  const room = useMemo<RoomState>(() => ({ lists, setLists, textView, insets, slot, width: roomSize.w, height: roomSize.h }), [lists, textView, insets, slot, roomSize]);

  useControlKeys({
    onFacet: (f) => { setFacet(f); document.getElementById(facetTabId(f))?.focus(); },
    onSearch: () => { if (searching) search.current?.focus(); else setSearching(true); },
    onLists: () => setLists((o) => !o),
    onText: () => setTextView((t) => !t),
    onEscape: () => {
      if (lists) { setLists(false); return; }
      if (drawer && subject) { setDrawer(false); return; }
      const p = escapeSelection(trace); if (p) update(p);
    },
  });

  // facet is already validated by useFacet; the own-property check keeps a bad key from reaching render.
  const Body = Object.hasOwn(BODY, facet) ? BODY[facet] : BODY.process;
  const listsLabel = facet === 'process' && !trace.run ? tr('Workflow runs') : tr(Object.hasOwn(LISTS, facet) ? LISTS[facet] : LISTS.process);

  return (
    <RoomContext.Provider value={room}>
      <div ref={roomEl} data-theme="dark" data-testid="control-room" data-facet={facet} style={{ '--cr-top': `${EDGE + hudH + 8}px`, '--cr-sheet-w': `${sheetWidth(roomSize.w)}px` } as CSSProperties}
        className={`cr-room cr-grid absolute inset-0 overflow-hidden ${reduced ? 'cr-reduced-motion' : ''}`}>
        <div ref={hud} data-testid="room-hud" className="cr-hud pointer-events-auto absolute inset-x-3 top-3 z-20">
          <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2">
            <h1 className="cr-display sr-only shrink-0 px-2 xl:not-sr-only">{tr('Control center')}</h1>
            <FacetTrack facet={facet} onFacet={setFacet} trace={trace} />
            <span aria-hidden className="mx-1 hidden h-6 w-px bg-[var(--cr-line)] lg:block" />
            <KpiChips trace={trace} />
            <div className="ml-auto flex min-w-0 items-center gap-0.5">
              <RunPicker trace={trace} go={go} />
              <span aria-hidden className="mx-1 h-5 w-px bg-[var(--cr-line)]" />
              {searching
                ? <ControlSearch ref={search} onPick={({ patch, facet: f }: SearchPick) => go(patch, f)} onDismiss={() => setSearching(false)} />
                : <button type="button" onClick={() => setSearching(true)} aria-label={tr('Search runs, tasks and agents')} aria-keyshortcuts="/" title={tr('Search (/)')} className={HUD_BTN}><Search aria-hidden className="size-4" /></button>}
              <button type="button" onClick={() => setLists((o) => !o)} aria-expanded={lists} aria-label={listsLabel} aria-keyshortcuts="L" title={`${listsLabel} (L)`} className={HUD_BTN}>
                <List aria-hidden className="size-4" /><span aria-hidden className="hidden 2xl:inline">{listsLabel}</span>
              </button>
              <button type="button" onClick={() => setTextView((t) => !t)} aria-pressed={textView} aria-label={tr('Text view')} aria-keyshortcuts="T" title={tr('Text view (T)')} className={HUD_BTN}>
                <Text aria-hidden className="size-4" /><span aria-hidden className="hidden 2xl:inline">{tr('Text view')}</span>
              </button>
              <HelpMenu />
            </div>
          </header>
          <div className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-[var(--cr-line)] px-4 py-2.5 [&:has(>[data-slot]:empty):not(:has(>[data-sel]))]:hidden">
            <div ref={setSlot} data-slot data-testid="room-context" className="min-w-0 flex-[1_1_420px]" />
            {hasSelection && (
              <div data-sel className="flex min-w-0 max-w-full items-center gap-1">
                <SelectionThread trace={trace} update={update} />
                {subject && !drawer && (
                  <button type="button" onClick={() => setDrawer(true)} className={HUD_BTN}><PanelRightOpen aria-hidden className="size-4" />{tr('Show details')}</button>
                )}
              </div>
            )}
          </div>
        </div>

        <div role="tabpanel" id={FACET_PANEL_ID} aria-labelledby={facetTabId(facet)} className="absolute inset-0" data-facet={facet}>
          <Body />
        </div>

        <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex items-end gap-2 transition-[right] duration-300" style={{ right: insets.right + 228 }}>
          <Legend />
          <div className="min-w-0 flex-1"><LatestEvents trace={trace} /></div>
        </div>

        <Inspector trace={trace} facet={facet} update={update} open={drawer} onClose={() => setDrawer(false)} />
      </div>
    </RoomContext.Provider>
  );
}
