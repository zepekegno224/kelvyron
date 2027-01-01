// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The review of a task by a person: what waits for them, why, and sending the work back.
//
// A change of executable configuration (V-04) waits for a person whatever happens next: it stays on
// the task until they accept the result. A later run starts from the files the earlier one left, so
// its own manifest does not show them: a rejected change, then a retry, completed without a person.
import { createHash } from 'node:crypto';
import { canonical, now } from '../util/ids.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { cleanText } from '../task-engine/task-annotations.mjs';

export const MAX_SENT_BACK = 5;
export const SEND_BACK_CHARS = 4000;
const MAX_FILES = 500;
const MORE = '[more files, not listed here: see the history of the task]';

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** The executable configuration changed by any run of the task and not accepted by a person yet. */
export const sensitiveOf = (t) => strings(t?.sensitiveChanges);

/** Adds what a run changed to what waits for the person. Returns the whole list. */
export function rememberSensitive(rt, id, files) {
  const more = strings(files);
  if (!more.length) return sensitiveOf(rt.tasks.get(id));
  const t = rt.state.update('tasks', id, (x) => {
    const cut = sensitiveOf(x).includes(MORE);
    const all = [...new Set([...sensitiveOf(x), ...more])].filter((f) => f !== MORE);
    // Never cut in silence: the person is told that there are more.
    x.sensitiveChanges = cut || all.length > MAX_FILES ? [...all.slice(0, MAX_FILES), MORE] : all;
    return x;
  });
  return sensitiveOf(t);
}

export const sentBackOf = (t) => (Array.isArray(t?.sentBack) ? t.sentBack : []).filter((x) => x && typeof x.text === 'string');

/** Identifies the result a person read: another run, check or sensitive change gives another value. */
export const resultDigest = (t) => createHash('sha256').update(canonical({
  id: t.id, attempts: t.attempts, finishedAt: t.result?.finishedAt ?? null, validatedAt: t.validation?.validatedAt ?? null, validation: t.validation?.status ?? null,
  sensitive: sensitiveOf(t), changed: strings(t.result?.verification?.observedChanges), sentBack: sentBackOf(t).length,
}), 'utf8').digest('hex');

/** The checks that failed: accepting needs a documented exception, in a terminal. */
export const failedChecks = (t) => (t.validation?.results ?? []).filter((r) => r.mandatory !== false && r.result === 'FAIL').map((r) => String(r.method));

/** Why the work cannot be sent back, or null. */
function notSentBack(t, executor) {
  if (executor !== 'agent' && executor !== 'ai') return 'No agent does this task.';
  if (t.result?.verification?.worktree) return 'This task was done in its own worktree, which cannot be used again. Reject it in a terminal and create a new task.';
  if (sentBackOf(t).length >= MAX_SENT_BACK) return `This task was already sent back ${MAX_SENT_BACK} times.`;
  return null;
}

/**
 * What a person has to know to review a task, or null when it does not wait for one.
 * why: SENSITIVE (executable configuration changed), SENT_BACK (redone as they asked), POLICY (the
 * task asks for a person), UNDECIDED (the checks could not settle it).
 */
export function personReview(t, executor) {
  if (t?.status !== 'REVIEW') return null;
  const sensitive = sensitiveOf(t); const back = sentBackOf(t);
  return {
    why: sensitive.length ? 'SENSITIVE' : back.length ? 'SENT_BACK' : t.executionPolicy?.humanReview ? 'POLICY' : 'UNDECIDED',
    sensitive, changed: strings(t.result?.verification?.observedChanges), failed: failedChecks(t),
    digest: resultDigest(t), sentBack: back.map((x) => ({ round: x.round, text: x.text, by: x.by, at: x.at })), cannotSendBack: notSentBack(t, executor),
  };
}

/**
 * The person sends the result of a task back with a comment: the task is READY again, the agent gets
 * the comment, and the new result comes back to the person. It approves nothing.
 */
export function sendBack(orc, id, { text, by }) {
  const rt = orc.rt;
  const comment = cleanText(text, SEND_BACK_CHARS, 'The comment');
  const t = rt.tasks.get(id);
  if (t.status !== 'REVIEW') throw new KelvyronError('CONFLICT', `Task ${id} is ${t.status}, not REVIEW`);
  const why = notSentBack(t, orc.executorFor(t));
  if (why) throw new KelvyronError('CONFLICT', why);
  const round = sentBackOf(t).length + 1;
  rt.tasks.transition(id, 'READY', { by, reason: `sent back by a person (${round}): ${comment.slice(0, 300)}` });
  rt.state.update('tasks', id, (x) => {
    x.sentBack = [...sentBackOf(x), { round, text: comment, by: String(by).slice(0, 120), at: now(), before: String(x.result?.output?.summary ?? '').slice(0, 2000) }];
    // A person asked for this run: it has its whole retry budget, and starts anew with the comment
    // instead of resuming the session of an earlier automatic retry.
    x.attempts = 0; delete x.autoRetry;
    x.validation = { ...x.validation, status: 'UNKNOWN', results: [] };
    return x;
  });
  rt.audit.record('task.sent_back', { id, round, chars: comment.length }, by);
  if (t.workflowRunId) rt.workflows.refresh(t.workflowRunId);
  orc.refreshActive();
  return rt.tasks.get(id);
}
