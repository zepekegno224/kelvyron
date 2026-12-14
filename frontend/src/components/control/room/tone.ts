// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { TaskStatus } from '../../../types/domain';
import type { StageDisplay } from '../../workflows/stageState';

/**
 * State colors of the control room. Each state also has a word (in labels and the legend) and a
 * line style (dashed for not started, double ring for needs a person, hatched for blocked), so the
 * canvas still reads in grayscale or for color-blind operators.
 */
export type Tone = 'run' | 'done' | 'hold' | 'block' | 'fail' | 'idle';
export const TONE_COLOR: Record<Tone, string> = {
  run: 'var(--cr-run)', done: 'var(--cr-done)', hold: 'var(--cr-hold)', block: 'var(--cr-block)', fail: 'var(--cr-fail)', idle: 'var(--cr-idle)',
};
export const TASK_TONE: Record<TaskStatus, Tone> = {
  RUNNING: 'run', COMPLETED: 'done', REVIEW: 'hold', BLOCKED: 'block', FAILED: 'fail', READY: 'idle', DRAFT: 'idle', CANCELLED: 'idle',
};
export const STAGE_TONE: Record<StageDisplay, Tone> = {
  running: 'run', done: 'done', review: 'hold', blocked: 'block', failed: 'fail', waiting: 'idle', ready: 'idle', cancelled: 'idle', unknown: 'idle',
};
/** Dashed outline: not started or unknown. */
export const dashedTask = (s: TaskStatus) => s === 'DRAFT' || s === 'READY' || s === 'CANCELLED';
export const dashedStage = (d: StageDisplay) => d === 'waiting' || d === 'unknown' || d === 'ready' || d === 'cancelled';

/** Shortens a label to fit a node; the full text stays in the accessible name and the tooltip. */
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Two-letter initials of an agent id or name ("senior-engineer" reads "SE"). */
export const initials = (n: string) => n.split(/[-_\s]+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
