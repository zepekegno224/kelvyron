// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task annotations: due date, comments and decisions, per acceptance criterion status, and the link
// between a blocked task and the approval request it waits for. All fields are optional on stored
// tasks: a task written before they existed simply has none (backward compatible, never an error).
//
// Comment text is untrusted: control characters are stripped, the length is capped, values that look
// like secrets are redacted before anything is stored, and consumers must render it as plain text.
import { TERMINAL_UNSAFE } from '../util/terminal.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { reportedFor } from '../validation/criteria-text.mjs';
import { criterionPath } from '../validation/quality-gates.mjs';

export const ANNOTATION_LIMITS = Object.freeze({
  commentChars: 2000, maxComments: 200, criterionNoteChars: 500, authorChars: 120,
  minYear: 2000, maxYear: 2100,
});
export const COMMENT_KINDS = Object.freeze(['comment', 'decision']);
export const CRITERION_STATUSES = Object.freeze(['PENDING', 'MET', 'NOT_MET']);

// ISO 8601 calendar date (YYYY-MM-DD) or date-time with seconds optional, fraction optional and a
// mandatory zone (Z or +HH:MM) so a stored due date is never ambiguous.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Validates and normalizes a due date. Returns the value as given (date or date-time), or throws. */
export function parseDueDate(value) {
  const s = typeof value === 'string' ? value : '';
  if (s.length > 40) throw new KelvyronError('VALIDATION', 'Due date is too long');
  const m = ISO_DATE.exec(s) ?? ISO_DATETIME.exec(s);
  if (!m) throw new KelvyronError('VALIDATION', 'Due date must be ISO 8601: YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS]Z (or with an offset such as +02:00)');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < ANNOTATION_LIMITS.minYear || y > ANNOTATION_LIMITS.maxYear) throw new KelvyronError('VALIDATION', `Due date year must be between ${ANNOTATION_LIMITS.minYear} and ${ANNOTATION_LIMITS.maxYear}`);
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) throw new KelvyronError('VALIDATION', 'Due date is not a real calendar date');
  if (m[4] !== undefined) {
    if (Number(m[4]) > 23 || Number(m[5]) > 59 || (m[6] !== undefined && Number(m[6]) > 59)) throw new KelvyronError('VALIDATION', 'Due date has an invalid time');
    const off = m[7] === 'Z' ? null : /^[+-](\d{2}):(\d{2})$/.exec(m[7]);
    if (off && (Number(off[1]) > 14 || Number(off[2]) > 59)) throw new KelvyronError('VALIDATION', 'Due date has an invalid time zone offset');
    if (Number.isNaN(Date.parse(s))) throw new KelvyronError('VALIDATION', 'Due date is not a valid date-time');
  }
  return s;
}

/** Strips control characters (newlines and tabs kept), redacts secrets and enforces a maximum length. */
export function cleanText(value, max, what = 'Text') {
  if (typeof value !== 'string') throw new KelvyronError('VALIDATION', `${what} is required`);
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/\r\n?/g, '\n').replace(TERMINAL_UNSAFE, '').trim();
  if (!s) throw new KelvyronError('VALIDATION', `${what} is empty`);
  if (s.length > max) throw new KelvyronError('VALIDATION', `${what} is longer than ${max} characters`);
  return redactString(s);
}

// ---- read helpers (tolerant of missing or malformed stored values) ----

const isStr = (v) => typeof v === 'string' && v.length > 0;

/** The approval id a blocked task waits for, from the stored link or its recorded blocked reason. */
export function interventionApprovalId(t) {
  if (t?.status !== 'BLOCKED') return null;
  if (isStr(t.intervention?.approvalId) && /^apr-[\w-]{1,80}$/.test(t.intervention.approvalId)) return t.intervention.approvalId;
  const m = typeof t.blockedReason === 'string' ? /^awaiting approval (apr-[\w-]{1,80})/.exec(t.blockedReason) : null;
  return m ? m[1] : null;
}

export function storedComments(t) {
  return (Array.isArray(t?.comments) ? t.comments : []).filter((c) => c && isStr(c.text) && COMMENT_KINDS.includes(c.kind));
}

// What the last attempt says of criterion i: KELVYRON's own check of it when there is one, else what
// the result of the task reports (with evidence, as the acceptance check requires). Nothing while the
// task is not finished, or when the attempt left no result.
function fromResult(t, criteria, i) {
  const none = { outcome: null, checked: false };
  const out = ['COMPLETED', 'REVIEW', 'FAILED'].includes(t.status) ? t.result?.output : null;
  if (!Array.isArray(out?.criteria)) return none;
  // Checks of an earlier attempt say nothing of this result.
  const current = !t.result.finishedAt || String(t.validation?.validatedAt ?? '') >= t.result.finishedAt;
  const checks = current && Array.isArray(t.validation?.results) ? t.validation.results : [];
  const path = criterionPath(criteria[i]);
  const own = checks.find((r) => r.gateId === `criteria:command:${i + 1}` || r.gateId === `criteria:contains:${i + 1}` || (path && r.gateId === 'criteria:files-exist'));
  if (own?.result === 'PASS') return { outcome: 'MET', checked: true };
  if (own?.result === 'FAIL' && (own.gateId !== 'criteria:files-exist' || own.evidence?.missing?.includes(path))) return { outcome: 'NOT_MET', checked: true };
  const said = reportedFor(out.criteria, criteria, i, { sameCount: true, numbered: true });
  if (!said) return none;
  const evidence = String(said.evidence ?? '').trim();
  // Reviews recorded before "met" held the reviewer's answer only say it in the evidence.
  if (said.met === false || (out.assessedCriteria && evidence.startsWith('assessed by the reviewer as NOT met'))) return { outcome: 'NOT_MET', checked: false };
  if (said.met === null) return { outcome: 'NOT_CHECKED', checked: false };
  return said.met === true && evidence.length >= 3 ? { outcome: 'MET', checked: false } : none;
}

/** Whether a person or an agent marked the criterion, "pending" included. */
export const isMarked = (c) => c.status !== 'PENDING' || Boolean(c.by);

/** The status shown for a criterion: the mark when there is one, else what the result says. */
export const shownStatus = (c) => (isMarked(c) ? c.status : c.outcome ?? 'PENDING');

/**
 * One entry per acceptance criterion: "status" is what was marked for the same text (PENDING when
 * nothing was), "outcome" what the last attempt says of it (MET, NOT_MET, NOT_CHECKED or null), with
 * "checked" when KELVYRON verified that itself.
 */
export function criteriaStatus(t) {
  const criteria = Array.isArray(t?.acceptanceCriteria) ? t.acceptanceCriteria.filter((x) => typeof x === 'string') : [];
  const stored = Array.isArray(t?.criteriaStatus) ? t.criteriaStatus : [];
  return criteria.map((criterion, index) => {
    const s = stored.find((x) => x && x.index === index && x.criterion === criterion && CRITERION_STATUSES.includes(x.status));
    return { index, criterion, status: s?.status ?? 'PENDING', by: isStr(s?.by) ? s.by : null, at: isStr(s?.at) ? s.at : null, note: isStr(s?.note) ? s.note : null, ...fromResult(t, criteria, index) };
  });
}
