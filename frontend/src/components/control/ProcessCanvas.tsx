import { memo, useMemo, type KeyboardEvent } from 'react';
import { FileText, Flag, GitFork, Play, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import type { Approval, Task, WorkflowRun, WorkflowStage } from '../../types/domain';
import { DISPLAY_LABEL, deriveStageStates, gateInfo, stageColumns, type StageDisplay } from '../workflows/stageState';
import { STATUS_META } from '../tasks/ticket';
import { orthogonalPath } from '../../utils/layered';
import { useReveal, type MiniItem } from './room/Viewport';
import { STAGE_TONE, TASK_TONE, TONE_COLOR, clip, dashedStage, initials } from './room/tone';

export const STAGE_W = 248;
const GAP_X = 72; const GAP_Y = 24; const PAD = 24; const TERM = 48; const LANE_HEAD = 44;
const HEAD_H = 60; const BAR_H = 14; const ROW_H = 32; const FOOT_H = 36;
const GATE = 64; const GATE_BOX_H = 112;
/** Vertical anchor of hand-offs, from the top of a stage box (header of a card, centre of a gate). */
const ANCHOR = 30;

export interface StageBox { x: number; y: number; h: number; col: number; gate: boolean }
export interface CanvasLayout {
  boxes: Map<string, StageBox>;
  width: number; height: number;
  starts: string[]; ends: string[];
  /** One lane per column (parallel stages share a lane). */
  lanes: { x: number; stages: string[] }[];
}

const isGateNode = (s: WorkflowStage) => !!s.gate && s.taskIds.length === 0;

/** Lanes from stage dependencies (parallel stages share one), Start terminal left, End terminal right. */
export function layoutProcess(stages: WorkflowStage[]): CanvasLayout {
  const cols = stageColumns(stages);
  const heightOf = (s: WorkflowStage) => (isGateNode(s) ? GATE_BOX_H : HEAD_H + BAR_H + Math.max(1, s.taskIds.length) * ROW_H + FOOT_H);
  const colH = cols.map((c) => c.reduce((a, s) => a + heightOf(s), 0) + GAP_Y * (c.length - 1));
  const inner = Math.max(160, ...colH);
  const height = PAD * 2 + LANE_HEAD + inner;
  const boxes = new Map<string, StageBox>();
  const lanes: CanvasLayout['lanes'] = [];
  cols.forEach((c, ci) => {
    const x = PAD + TERM + GAP_X + ci * (STAGE_W + GAP_X);
    lanes.push({ x, stages: c.map((s) => s.key) });
    let y = PAD + LANE_HEAD + (inner - colH[ci]) / 2;
    for (const s of c) { const h = heightOf(s); boxes.set(s.key, { x, y, h, col: ci, gate: isGateNode(s) }); y += h + GAP_Y; }
  });
  const keys = new Set(stages.map((s) => s.key));
  const starts = stages.filter((s) => !s.dependsOn.some((d) => keys.has(d))).map((s) => s.key);
  const needed = new Set(stages.flatMap((s) => s.dependsOn));
  const ends = stages.filter((s) => !needed.has(s.key)).map((s) => s.key);
  const width = PAD * 2 + TERM * 2 + GAP_X * 2 + cols.length * STAGE_W + Math.max(0, cols.length - 1) * GAP_X;
  return { boxes, width, height, starts, ends, lanes };
}

/** Minimap rectangles for a process layout. */
export function processMini(run: WorkflowRun, layout: CanvasLayout): MiniItem[] {
  const states = deriveStageStates(run.stages, run.blockers);
  return run.stages.map((s) => { const b = layout.boxes.get(s.key)!; return { x: b.x, y: b.y, w: STAGE_W, h: b.h, tone: TONE_COLOR[STAGE_TONE[states.get(s.key) ?? 'unknown']] }; });
}

/** Rectangle of a stage or of the stage holding a task, for camera moves. */
export function processFocusRect(run: WorkflowRun, layout: CanvasLayout, taskId: string | null): { x: number; y: number; w: number; h: number } | null {
  if (!taskId) return null;
  const s = run.stages.find((x) => x.taskIds.includes(taskId));
  const b = s ? layout.boxes.get(s.key) : null;
  return b ? { x: b.x, y: b.y, w: STAGE_W, h: b.h } : null;
}

/** What the process map emphasises: the plan, live execution, or what each step produced. */
export type ProcessMode = 'process' | 'execution' | 'deliverables';
export interface DeliverableMark { id: string; name: string }

const ACTIVE = new Set(['RUNNING', 'REVIEW', 'BLOCKED', 'FAILED']);
const activate = (fn: () => void) => (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } };

/** Shared SVG definitions: arrow heads and the hatch used for blocked work. */
export function SceneDefs() {
  const head = (id: string, fill: string) => <marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1,1.5 L9,5 L1,8.5 z" fill={fill} /></marker>;
  return (
    <defs>
      {head('cr-arrow', 'var(--cr-edge)')}
      {head('cr-arrow-done', 'var(--cr-done)')}
      {head('cr-arrow-run', 'var(--cr-run)')}
      {head('cr-arrow-hold', 'var(--cr-hold)')}
      <pattern id="cr-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--cr-block)" strokeWidth="1.6" strokeOpacity="0.35" /></pattern>
    </defs>
  );
}

/**
 * Process map of one workflow run for the control room canvas. One lane per step (parallel stages
 * share a lane, marked "in parallel"), Start and End terminals, stage cards with a state rail,
 * a progress fill (finished tasks of the stage), their tasks as focusable buttons and the agents
 * as initials. Human gates without tasks are diamonds with a shield (approved, waiting, rejected).
 * The current stage is outlined and glows. Hand-offs are routed orthogonally; finished ones are
 * solid, ones feeding running work flow (only when live), the rest dashed. Modes add live
 * execution (pulsing running work, idle work dimmed) or the deliverables each task produced.
 */
export const ProcessScene = memo(function ProcessScene({ run, layout, tasks, approvals, mode, selectedTask, onSelectTask, deliverables, selectedDeliverable, onSelectDeliverable }: {
  run: WorkflowRun; layout: CanvasLayout; tasks: Task[]; approvals: Approval[]; mode: ProcessMode;
  selectedTask: string | null; onSelectTask: (id: string) => void;
  deliverables?: Map<string, DeliverableMark[]>; selectedDeliverable?: string | null; onSelectDeliverable?: (taskId: string, id: string) => void;
}) {
  const states = useMemo(() => deriveStageStates(run.stages, run.blockers), [run.stages, run.blockers]);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const reveal = useReveal();
  const midY = PAD + LANE_HEAD + (layout.height - PAD * 2 - LANE_HEAD) / 2;
  const startX = PAD; const endX = layout.width - PAD - TERM;
  const doneAll = run.status === 'COMPLETED';
  const hot = (d: StageDisplay | undefined) => d === 'running' || d === 'review';
  const outX = (k: string) => { const b = layout.boxes.get(k)!; return b.gate ? b.x + STAGE_W / 2 + GATE / 2 : b.x + STAGE_W; };
  const inX = (k: string) => { const b = layout.boxes.get(k)!; return b.gate ? b.x + STAGE_W / 2 - GATE / 2 : b.x; };
  const ay = (k: string) => layout.boxes.get(k)!.y + (layout.boxes.get(k)!.gate ? GATE / 2 + 2 : ANCHOR);

  return (
    <g role="group" aria-label={`Process map of ${run.name}, ${run.stages.length} stages from start to end`} data-testid="process-canvas" data-mode={mode}>
      <SceneDefs />
      <g aria-hidden>
        {layout.lanes.map((l, i) => (
          <g key={i} data-lane={i}>
            <rect x={l.x - GAP_X / 2 + 6} y={PAD} width={STAGE_W + GAP_X - 12} height={layout.height - PAD * 2} rx={14} fill={i % 2 ? 'transparent' : 'var(--cr-lane)'} stroke="var(--cr-line)" strokeOpacity={0.5} />
            <text x={l.x} y={PAD + 26} fontSize={11.5} fontWeight={500} fill="var(--cr-faint)">Step {i + 1}{l.stages.length > 1 ? `, ${l.stages.length} in parallel` : ''}</text>
            {l.stages.length > 1 && (() => {
              const ys = l.stages.map((k) => layout.boxes.get(k)!); const y1 = ys[0].y + 8; const y2 = ys[ys.length - 1].y + ys[ys.length - 1].h - 8;
              return <g><GitFork x={l.x + STAGE_W - 18} y={PAD + 14} width={14} height={14} color="var(--cr-faint)" /><path d={`M${l.x - 12},${y1} h-6 V${y2} h6`} fill="none" stroke="var(--cr-line-strong)" strokeWidth={1.5} /></g>;
            })()}
          </g>
        ))}
        {layout.starts.map((k) => <path key={`s-${k}`} d={orthogonalPath([{ x: startX + TERM, y: midY }, { x: inX(k), y: ay(k) }])} fill="none" stroke="var(--cr-done)" strokeOpacity={0.8} strokeWidth={1.5} markerEnd="url(#cr-arrow-done)" />)}
        {run.stages.flatMap((s) => s.dependsOn.map((d) => {
          if (!layout.boxes.has(d) || !layout.boxes.has(s.key)) return null;
          const done = states.get(d) === 'done';
          const flowing = done && hot(states.get(s.key));
          return <path key={`${d}>${s.key}`} data-edge={`${d}>${s.key}`} data-flow={flowing ? 'live' : done ? 'done' : 'pending'} d={orthogonalPath([{ x: outX(d), y: ay(d) }, { x: inX(s.key), y: ay(s.key) }])} fill="none"
            className={flowing ? 'cr-flow' : undefined} stroke={flowing ? 'var(--cr-run)' : done ? 'var(--cr-done)' : 'var(--cr-edge)'} strokeWidth={flowing ? 2 : 1.5}
            strokeDasharray={flowing ? '8 6' : done ? undefined : '4 4'} markerEnd={`url(#${flowing ? 'cr-arrow-run' : done ? 'cr-arrow-done' : 'cr-arrow'})`} />;
        }))}
        {layout.ends.map((k) => <path key={`e-${k}`} d={orthogonalPath([{ x: outX(k), y: ay(k) }, { x: endX, y: midY }])} fill="none" stroke={doneAll ? 'var(--cr-done)' : 'var(--cr-edge)'} strokeWidth={1.5} strokeDasharray={doneAll ? undefined : '4 4'} markerEnd={`url(#${doneAll ? 'cr-arrow-done' : 'cr-arrow'})`} />)}
        <Terminal x={startX} y={midY - TERM / 2} label="Start" reached />
        <Terminal x={endX} y={midY - TERM / 2} label="End" reached={doneAll} />
      </g>
      {run.stages.map((s, i) => {
        const b = layout.boxes.get(s.key)!;
        const d = states.get(s.key) ?? 'unknown';
        const tone = TONE_COLOR[STAGE_TONE[d]];
        const gate = s.gate ? gateInfo(s, approvals) : null;
        const current = run.currentStage === s.key;
        const dim = mode === 'execution' && !hot(d) && d !== 'blocked' && d !== 'failed';
        const stageLabel = `Stage ${i + 1} of ${run.stages.length}: ${s.title}, ${DISPLAY_LABEL[d]}${current ? ', current stage' : ''}${s.kind === 'PARALLEL' ? ', tasks run in parallel' : ''}${gate ? `, human gate ${gate.state}` : ''}`;
        if (b.gate) {
          const GateIcon = gate?.state === 'approved' ? ShieldCheck : gate?.state === 'rejected' ? ShieldX : ShieldQuestion;
          const gtone = gate?.state === 'approved' ? 'var(--cr-done)' : gate?.state === 'rejected' ? 'var(--cr-fail)' : gate?.state === 'pending' ? 'var(--cr-hold)' : tone;
          return (
            <g key={s.key} role="group" data-stage={s.key} data-state={d} data-gate={gate?.state ?? 'unknown'} transform={`translate(${b.x},${b.y})`} opacity={dim ? 0.6 : 1} aria-label={stageLabel}>
              <g aria-hidden transform={`translate(${STAGE_W / 2},${GATE / 2 + 2})`} className={current ? 'cr-glow' : undefined}>
                {current && gate?.state === 'pending' && <rect className="cr-pulse" x={-GATE / 2 - 4} y={-GATE / 2 - 4} width={GATE + 8} height={GATE + 8} rx={10} transform="rotate(45)" fill="none" stroke={gtone} strokeWidth={2} />}
                <rect x={-GATE / 2 + 6} y={-GATE / 2 + 6} width={GATE - 12} height={GATE - 12} rx={8} transform="rotate(45)" fill="var(--cr-node)" stroke={current ? 'var(--cr-accent)' : gtone} strokeWidth={current ? 2 : 1.5} strokeDasharray={gate?.state === 'pending' ? undefined : dashedStage(d) ? '4 3' : undefined} />
                <GateIcon x={-10} y={-10} width={20} height={20} color={gtone} />
              </g>
              <text aria-hidden x={STAGE_W / 2} y={GATE + 22} fontSize={13} fontWeight={600} textAnchor="middle" fill="var(--cr-text)">{clip(s.title, 30)}<title>{s.title}</title></text>
              <text aria-hidden x={STAGE_W / 2} y={GATE + 40} fontSize={11.5} textAnchor="middle" fill="var(--cr-muted)">Human gate, {gate?.state === 'pending' ? 'waiting for a person' : gate?.state ?? 'unknown'}</text>
            </g>
          );
        }
        const own = s.taskIds.map((id) => byId.get(id)).filter((t): t is Task => !!t);
        const doneN = own.filter((t) => t.status === 'COMPLETED').length;
        const frac = s.taskIds.length ? doneN / s.taskIds.length : d === 'done' ? 1 : 0;
        return (
          <g key={s.key} role="group" data-stage={s.key} data-state={d} data-current={current || undefined} transform={`translate(${b.x},${b.y})`} opacity={dim ? 0.6 : 1} aria-label={stageLabel}>
            {d === 'running' && <rect aria-hidden className="cr-pulse" x={-4} y={-4} width={STAGE_W + 8} height={b.h + 8} rx={16} fill="none" stroke="var(--cr-run)" strokeWidth={2} />}
            <g aria-hidden className={current ? 'cr-glow' : undefined}>
              <rect width={STAGE_W} height={b.h} rx={12} fill={d === 'blocked' ? 'url(#cr-hatch)' : 'var(--cr-node)'} />
              {d === 'blocked' && <rect width={STAGE_W} height={b.h} rx={12} fill="var(--cr-node)" fillOpacity={0.6} />}
              <rect width={STAGE_W} height={b.h} rx={12} fill="none" stroke={current ? 'var(--cr-accent)' : 'var(--cr-line-strong)'} strokeWidth={current ? 2 : 1} strokeDasharray={dashedStage(d) ? '5 4' : undefined} />
              <rect x={0} y={14} width={3} height={b.h - 28} rx={1.5} fill={tone} />
              {d === 'review' && <rect x={3} y={3} width={STAGE_W - 6} height={b.h - 6} rx={10} fill="none" stroke={tone} strokeOpacity={0.5} />}
            </g>
            <g aria-hidden>
              <circle cx={20} cy={22} r={4} fill={tone} />
              <text x={30} y={26} fontSize={11.5} fill="var(--cr-muted)">Stage {i + 1}, <tspan fill="var(--cr-text)">{DISPLAY_LABEL[d]}</tspan>{current ? ', current' : ''}</text>
              {s.kind === 'PARALLEL' && <GitFork x={STAGE_W - (s.gate ? 44 : 26)} y={14} width={14} height={14} color="var(--cr-faint)" />}
              {s.gate && <ShieldQuestion x={STAGE_W - 26} y={14} width={14} height={14} color={gate?.state === 'pending' ? 'var(--cr-hold)' : 'var(--cr-faint)'} />}
              <text x={16} y={48} fontSize={14} fontWeight={600} fill="var(--cr-text)">{clip(s.title, 27)}<title>{s.title}</title></text>
              <g transform={`translate(16,${HEAD_H})`}>
                <rect width={STAGE_W - 76} height={4} rx={2} fill="rgb(140 168 214 / 0.16)" />
                <rect width={(STAGE_W - 76) * frac} height={4} rx={2} fill={tone} data-progress={Math.round(frac * 100)} />
                <text x={STAGE_W - 66} y={5} fontSize={11} fill="var(--cr-muted)" className="cr-mono">{doneN}/{s.taskIds.length}</text>
              </g>
            </g>
            {s.taskIds.length === 0 && (
              <text aria-hidden x={16} y={HEAD_H + BAR_H + 20} fontSize={12} fill="var(--cr-muted)">{gate ? `Decision ${gate.state === 'pending' ? 'waiting for a person' : gate.state}` : 'No task reported'}</text>
            )}
            {s.taskIds.map((id, ti) => {
              const t = byId.get(id);
              const y = HEAD_H + BAR_H + ti * ROW_H;
              const sel = selectedTask === id;
              const ttone = t ? TONE_COLOR[TASK_TONE[t.status]] : 'var(--cr-idle)';
              const Icon = t ? STATUS_META[t.status].icon : null;
              const marks = mode === 'deliverables' ? deliverables?.get(id) ?? [] : [];
              const tdim = mode === 'execution' && t && !ACTIVE.has(t.status);
              const rowW = STAGE_W - 16 - (marks.length ? 46 : 0);
              const showAgent = mode === 'execution' && !!t?.assignedAgent;
              return (
                <g key={id} transform={`translate(8,${y})`} opacity={tdim ? 0.6 : 1}>
                  <g className="cr-node cr-row" role="button" tabIndex={0} data-task={id} aria-pressed={sel}
                    aria-label={`${t?.title ?? id}, ${t ? STATUS_META[t.status].label : 'not loaded'}${t?.assignedAgent ? `, ${t.assignedAgent}` : ''}`}
                    onClick={() => onSelectTask(id)} onKeyDown={activate(() => onSelectTask(id))} onFocus={() => reveal(b.x, b.y + y, STAGE_W, ROW_H)}>
                    <title>{t?.title ?? id}</title>
                    <rect className="cr-row-bg" width={rowW} height={ROW_H - 4} y={2} rx={7} fill={sel ? 'rgb(106 168 255 / 0.18)' : 'transparent'} stroke={sel ? 'var(--cr-accent)' : 'none'} />
                    <rect className="cr-focus" x={-2} y={0} width={rowW + 4} height={ROW_H} rx={8} />
                    {mode === 'execution' && t?.status === 'RUNNING' && <circle aria-hidden className="cr-pulse" cx={16} cy={16} r={9} fill="none" stroke="var(--cr-run)" strokeWidth={2} />}
                    {Icon ? <Icon aria-hidden x={9} y={9} width={14} height={14} color={ttone} strokeWidth={2.2} /> : <circle aria-hidden cx={16} cy={16} r={6} fill="none" stroke="var(--cr-idle)" strokeDasharray="2 2" />}
                    <text aria-hidden x={30} y={20} fontSize={12.5} fill="var(--cr-text)">{clip(t?.title ?? id, showAgent ? 22 : marks.length ? 21 : 27)}</text>
                    {showAgent && (
                      <g aria-hidden transform={`translate(${rowW - 14},16)`}><circle r={10} fill="var(--cr-node-hi)" stroke={ttone} strokeOpacity={0.7} /><text y={3.5} fontSize={9} fontWeight={600} textAnchor="middle" fill="var(--cr-muted)">{initials(t!.assignedAgent!)}</text></g>
                    )}
                  </g>
                  {marks.length > 0 && (
                    <g className="cr-node" role="button" tabIndex={0} data-deliverable-mark={id} aria-pressed={marks.some((m) => m.id === selectedDeliverable)}
                      aria-label={`${marks.length} deliverable${marks.length === 1 ? '' : 's'} from ${t?.title ?? id}: ${marks.map((m) => m.name).join(', ')}`}
                      onClick={() => onSelectDeliverable?.(id, marks[0].id)} onKeyDown={activate(() => onSelectDeliverable?.(id, marks[0].id))} onFocus={() => reveal(b.x, b.y + y, STAGE_W, ROW_H)}
                      transform={`translate(${rowW + 6},4)`}>
                      <rect width={40} height={ROW_H - 8} rx={12} fill={marks.some((m) => m.id === selectedDeliverable) ? 'rgb(106 168 255 / 0.25)' : 'var(--cr-node-hi)'} stroke="var(--cr-accent)" strokeOpacity={0.6} />
                      <rect className="cr-focus" x={-2} y={-2} width={44} height={ROW_H - 4} rx={14} />
                      <FileText aria-hidden x={7} y={5.5} width={13} height={13} color="var(--cr-accent)" />
                      <text aria-hidden x={24} y={16.5} fontSize={11} fontWeight={600} fill="var(--cr-text)">{marks.length}</text>
                    </g>
                  )}
                </g>
              );
            })}
            <g aria-hidden transform={`translate(16,${b.h - FOOT_H / 2})`}>
              {s.agents.slice(0, 4).map((a, ai) => (
                <g key={a} transform={`translate(${10 + ai * 16},0)`}><circle r={10} fill="var(--cr-node-hi)" stroke="var(--cr-node)" strokeWidth={2} /><text y={3.5} fontSize={9} fontWeight={600} textAnchor="middle" fill="var(--cr-muted)">{initials(a)}</text></g>
              ))}
              <text x={s.agents.length ? 20 + Math.min(4, s.agents.length) * 16 : 0} y={4} fontSize={11} fill="var(--cr-faint)">{clip(s.agents.length ? s.agents.join(', ') : 'No agent assigned', s.agents.length ? 22 : 30)}<title>{s.agents.join(', ')}</title></text>
              {s.taskIds.length > 0 && (
                <g transform={`translate(${STAGE_W - 32 - 40},-10)`}><rect width={40} height={20} rx={10} fill="var(--cr-node-hi)" stroke="var(--cr-line)" /><text x={20} y={14} fontSize={11} textAnchor="middle" fill="var(--cr-muted)">{s.taskIds.length} task{s.taskIds.length === 1 ? '' : 's'}</text></g>
              )}
            </g>
          </g>
        );
      })}
    </g>
  );
});

function Terminal({ x, y, label, reached }: { x: number; y: number; label: string; reached: boolean }) {
  const I = label === 'End' ? Flag : Play;
  return (
    <g transform={`translate(${x},${y})`}>
      <circle cx={TERM / 2} cy={TERM / 2} r={TERM / 2 - 1} fill="var(--cr-node)" stroke={reached ? 'var(--cr-done)' : 'var(--cr-edge)'} strokeWidth={1.5} strokeDasharray={reached ? undefined : '4 3'} />
      <I x={TERM / 2 - 6} y={9} width={12} height={12} color={reached ? 'var(--cr-done)' : 'var(--cr-faint)'} />
      <text x={TERM / 2} y={34} fontSize={11} fontWeight={500} textAnchor="middle" fill="var(--cr-text)">{label}</text>
    </g>
  );
}
