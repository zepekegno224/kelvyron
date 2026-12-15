// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useRoom, type Insets } from './context';
import { tr } from '../../../i18n';

/** A rectangle in scene coordinates, drawn on the minimap. */
export interface MiniItem { x: number; y: number; w: number; h: number; tone: string }

interface View { x: number; y: number; k: number }
const MIN_K = 0.15; const MAX_K = 2.5; const STEP = 1.25; const PAN = 64;
/** Below this zoom, cards are drawn as plain state shapes (level of detail). */
export const LOD_FAR = 0.5;
const FALLBACK = { w: 1200, h: 720 };
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

const RevealContext = createContext<(x: number, y: number, w: number, h: number) => void>(() => {});
/** Lets a focused node ask the viewport to bring it into view (keyboard users never lose focus off screen). */
export const useReveal = () => useContext(RevealContext);

/**
 * View that shows the scene in the free area. `floor` keeps labels readable on the first view of a
 * wide scene (it then starts at its left edge and pans); Fit (0) uses no floor and shows it all.
 */
function fitView(cw: number, ch: number, w: number, h: number, ins: Insets, floor = MIN_K): View {
  const aw = Math.max(120, cw - ins.left - ins.right); const ah = Math.max(120, ch - ins.top - ins.bottom);
  const k = clampK(Math.max(floor, Math.min(aw / Math.max(1, w), ah / Math.max(1, h), 1.15)));
  return { k, x: ins.left + Math.max(0, (aw - w * k) / 2), y: ins.top + (h * k <= ah ? (ah - h * k) / 2 : 0) };
}
/** Readable zoom floor of the first view. */
export const READABLE = 0.85;

/**
 * Pan and zoom surface of the control room. The scene (children, in scene coordinates) is drawn
 * once inside one SVG group; panning and zooming only change that group's transform, so a 500 node
 * scene is not re-rendered while the view moves (the scene is passed as a memoized element).
 * Mouse: drag the background to pan, wheel or two-finger scroll to pan, Ctrl or pinch to zoom.
 * Keyboard (focus inside the canvas): arrows pan, + and - zoom, 0 fits. Arrows a node handles
 * itself (graph navigation) are not used for panning.
 */
export function Viewport({ label, width, height, children, mini, fitKey, help, focus }: {
  label: string; width: number; height: number; children: ReactNode; mini: MiniItem[]; fitKey: string; help: string;
  /** Rectangle to bring to the centre of the free area when it changes (the selection). */
  focus?: { key: string; x: number; y: number; w: number; h: number } | null;
}) {
  const { insets } = useRoom();
  const insRef = useRef(insets); insRef.current = insets;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(FALLBACK);
  const [view, setView] = useState<View>(() => fitView(FALLBACK.w, FALLBACK.h, width, height, insets, READABLE));
  const [instant, setInstant] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const helpId = useId();
  const viewRef = useRef(view); viewRef.current = view;
  const sizeRef = useRef(size); sizeRef.current = size;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => { const w = el.clientWidth || FALLBACK.w; const h = el.clientHeight || FALLBACK.h; setSize((s) => (s.w === w && s.h === h ? s : { w, h })); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => setView(fitView(sizeRef.current.w, sizeRef.current.h, width, height, insRef.current)), [width, height]);
  // One camera rule: with a selection, centre it in the free area; otherwise a readable fit of the
  // scene. It runs again when the scene changes, the room resizes, or the HUD or a sheet changes
  // the free area (so the selection never hides behind the inspector, nor the scene behind the HUD).
  const focusKey = focus ? focus.key : '';
  const insKey = `${insets.top}:${insets.right}:${insets.bottom}:${insets.left}`;
  const focusRef = useRef(focus); focusRef.current = focus;
  useEffect(() => {
    const f = focusRef.current; const ins = insRef.current;
    if (!f) { setView(fitView(size.w, size.h, width, height, ins, READABLE)); return; }
    setView((v) => {
      const k = clampK(Math.max(v.k, READABLE));
      const cx = ins.left + (size.w - ins.left - ins.right) / 2; const cy = ins.top + (size.h - ins.top - ins.bottom) / 2;
      return { k, x: cx - (f.x + f.w / 2) * k, y: cy - (f.y + f.h / 2) * k };
    });
  }, [fitKey, size.w, size.h, width, height, insKey, focusKey]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => setView((v) => {
    const k = clampK(v.k * factor);
    const px = cx ?? sizeRef.current.w / 2; const py = cy ?? sizeRef.current.h / 2;
    return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
  }), []);
  const panBy = useCallback((dx: number, dy: number) => setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy })), []);

  const reveal = useCallback((x: number, y: number, w: number, h: number) => {
    const v = viewRef.current; const s = sizeRef.current; const INSET = insRef.current;
    const left = v.x + x * v.k; const top = v.y + y * v.k; const right = left + w * v.k; const bottom = top + h * v.k;
    let dx = 0; let dy = 0;
    if (left < INSET.left) dx = INSET.left - left; else if (right > s.w - INSET.right) dx = s.w - INSET.right - right;
    if (top < INSET.top) dy = INSET.top - top; else if (bottom > s.h - INSET.bottom) dy = s.h - INSET.bottom - bottom;
    if (dx || dy) panBy(dx, dy);
  }, [panBy]);

  // Wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setInstant(true); clearTimeout(t); t = setTimeout(() => setInstant(false), 160);
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
      else panBy(-e.deltaX, -e.deltaY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); clearTimeout(t); };
  }, [zoomAt, panBy]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.key;
    if (k === 'ArrowLeft') panBy(PAN, 0);
    else if (k === 'ArrowRight') panBy(-PAN, 0);
    else if (k === 'ArrowUp') panBy(0, PAN);
    else if (k === 'ArrowDown') panBy(0, -PAN);
    else if (k === '+' || k === '=') zoomAt(STEP);
    else if (k === '-' || k === '_') zoomAt(1 / STEP);
    else if (k === '0') fit();
    else return;
    e.preventDefault();
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('.cr-node, button, a, input, select')) return;
    drag.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }));
  };
  const endDrag = () => { drag.current = null; setDragging(false); };

  const pct = Math.round(view.k * 100);
  return (
    <RevealContext.Provider value={reveal}>
      <div ref={box} role="region" aria-roledescription="canvas" aria-label={label} aria-describedby={helpId} tabIndex={0}
        data-testid="room-canvas" data-lod={view.k < LOD_FAR ? 'far' : 'near'} data-zoom={view.k.toFixed(3)} data-pan={`${Math.round(view.x)},${Math.round(view.y)}`}
        onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
        className={`cr-viewport absolute inset-0 overflow-hidden outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--cr-accent)] ${dragging ? 'cr-dragging' : 'cursor-grab'} ${view.k < LOD_FAR ? 'cr-lod-far' : ''}`}>
        <p id={helpId} className="sr-only">{help} {tr('Arrow keys pan the canvas, plus and minus zoom, 0 fits it to the screen. Tab moves between items; the Text view button shows the same content as lists.')}</p>
        <svg className="block size-full">
          <g className={`cr-world ${instant ? 'cr-instant' : ''}`} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0' }}>
            {children}
          </g>
        </svg>
      </div>
      <div className="pointer-events-none absolute bottom-3 z-20 flex items-end gap-2 transition-[right] duration-300" style={{ right: Math.max(12, insets.right - 12) }}>
        <Minimap items={mini} width={width} height={height} view={view} size={size} onCenter={(x, y) => setView((v) => ({ ...v, x: size.w / 2 - x * v.k, y: size.h / 2 - y * v.k }))} />
        <div role="group" aria-label={tr('Zoom')} className="cr-hud pointer-events-auto flex flex-col items-center p-1">
          <button type="button" onClick={() => zoomAt(STEP)} disabled={view.k >= MAX_K} aria-label={tr('Zoom in')} aria-keyshortcuts="+" title={tr('Zoom in (+)')} className="grid size-8 place-items-center rounded-md text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)] disabled:opacity-40"><Plus aria-hidden className="size-4" /></button>
          <span className="py-0.5 text-[11px] tabular-nums text-[var(--cr-muted)]" aria-live="polite" data-testid="zoom-level">{pct}%</span>
          <button type="button" onClick={() => zoomAt(1 / STEP)} disabled={view.k <= MIN_K} aria-label={tr('Zoom out')} aria-keyshortcuts="-" title={tr('Zoom out (-)')} className="grid size-8 place-items-center rounded-md text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)] disabled:opacity-40"><Minus aria-hidden className="size-4" /></button>
          <button type="button" onClick={fit} aria-label={tr('Fit to screen')} aria-keyshortcuts="0" title={tr('Fit to screen (0)')} className="grid size-8 place-items-center rounded-md text-[var(--cr-muted)] hover:bg-[var(--cr-ink)]/5 hover:text-[var(--cr-text)]"><Maximize aria-hidden className="size-4" /></button>
        </div>
      </div>
    </RevealContext.Provider>
  );
}

const MINI_W = 176; const MINI_H = 112; const MINI_MIN_H = 40;

/** Overview of the whole scene with the visible area outlined; a click centers the view there. */
const Minimap = memo(function Minimap({ items, width, height, view, size, onCenter }: {
  items: MiniItem[]; width: number; height: number; view: View; size: { w: number; h: number }; onCenter: (x: number, y: number) => void;
}) {
  const m = Math.min(MINI_W / Math.max(1, width), MINI_H / Math.max(1, height));
  // The minimap takes the shape of the scene: a long, flat process is a strip, not a mostly empty box.
  const mw = Math.max(MINI_MIN_H, Math.round(width * m)); const mh = Math.max(MINI_MIN_H, Math.round(height * m));
  const rects = useMemo(() => items.map((r, i) => <rect key={i} x={r.x * m} y={r.y * m} width={Math.max(1.5, r.w * m)} height={Math.max(1.5, r.h * m)} rx={1} fill={r.tone} />), [items, m]);
  const vx = (-view.x / view.k) * m; const vy = (-view.y / view.k) * m;
  return (
    <div className="cr-hud pointer-events-auto hidden p-1.5 sm:block">
      <svg width={mw} height={mh} role="img" aria-label={tr('Minimap: the whole canvas, with the visible area outlined. Click to move there.')}
        className="block cursor-pointer" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onCenter((e.clientX - r.left) / m, (e.clientY - r.top) / m); }}>
        <g opacity={0.85}>{rects}</g>
        <rect x={vx} y={vy} width={(size.w / view.k) * m} height={(size.h / view.k) * m} fill="var(--cr-select)" stroke="var(--cr-accent)" strokeWidth={1} rx={2} />
      </svg>
    </div>
  );
});
