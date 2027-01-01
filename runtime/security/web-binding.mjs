// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// What a web approval decision signs. Shared by the API server (which builds and checks it), the
// approval daemon (which recomputes it from the grant it is asked to sign) and the browser (which
// recomputes the digest before asking the authenticator, frontend/src/services/auth/webauthn.ts).
//
// The WebAuthn challenge of a decision step-up is base64url(SHA-256(canonical(binding))). The
// binding holds the approval's identifying fields, the decision, the grant expiry and uses, the
// reason, a single-use nonce and a validity window. The authenticator signs the challenge inside
// clientDataJSON, so a valid assertion proves the user verified on their authenticator while the
// page showed exactly these fields: an assertion obtained for one approval, decision, expiry or
// reason is useless for any other.
import { createHash } from 'node:crypto';
import { canonical } from '../core/util/ids.mjs';

export const DECISIONS = Object.freeze(['APPROVE', 'REJECT', 'REVOKE']);
export const BINDING_KIND = 'kelvyron.web.decision';
export const STEP_UP_MS = 2 * 60 * 1000;

const ctx = (c) => (c && (c.taskId || c.missionId) ? { ...(c.taskId ? { taskId: String(c.taskId) } : {}), ...(c.missionId ? { missionId: String(c.missionId) } : {}) } : null);

/** The approval fields a decision binds (same identity fields as a daemon grant, plus the class). */
export const approvalBinding = (r) => ({
  id: String(r.id), action: String(r.action), target: String(r.target), environment: String(r.environment),
  scope: String(r.scope ?? r.target), class: String(r.class), context: ctx(r.context),
});

export function decisionBinding({ approval, decision, expiresInMinutes = null, maxUses = null, reason, nonce, rpId, issuedAt, notAfter }) {
  return {
    v: 1, kind: BINDING_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter),
    decision: String(decision), approval: approvalBinding(approval),
    grant: decision === 'APPROVE' ? { expiresInMinutes: Number(expiresInMinutes), maxUses: Number(maxUses) } : null,
    reason: String(reason ?? ''),
  };
}

/** base64url(SHA-256(canonical JSON of the binding)): the WebAuthn challenge of a decision. */
export const bindingChallenge = (binding) => createHash('sha256').update(canonical(binding), 'utf8').digest('base64url');

/** Structural check of a binding received from a client (no trust: every field is re-derived by the verifier). */
export function isBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === BINDING_KIND && DECISIONS.includes(b.decision)
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && b.approval && typeof b.approval === 'object' && typeof b.reason === 'string' && canonical(b).length <= 8192);
}

// Several pending requests approved with one passkey. The binding lists every approval it
// covers (the same identity fields as one decision, in the order the person saw them) and one grant;
// the authenticator signs the digest, so the assertion covers exactly that list.
export const BATCH_KIND = 'kelvyron.web.batch-decision';
export const BATCH_MAX = 20;

export function batchBinding({ approvals, expiresInMinutes, maxUses, reason, nonce, rpId, issuedAt, notAfter }) {
  return {
    v: 1, kind: BATCH_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter),
    decision: 'APPROVE', approvals: approvals.map(approvalBinding),
    grant: { expiresInMinutes: Number(expiresInMinutes), maxUses: Number(maxUses) }, reason: String(reason ?? ''),
  };
}

export function isBatchBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === BATCH_KIND && b.decision === 'APPROVE'
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && Array.isArray(b.approvals) && b.approvals.length >= 1 && b.approvals.length <= BATCH_MAX && b.grant && typeof b.reason === 'string'
    && canonical(b).length <= 8192 * 4);
}

// An objective started from the web UI with "let the agents decide". The person confirms
// the autonomy mandate (run.autonomy) with the passkey; the binding holds the SHA-256 of the objective
// text, its length and the budget, so what was signed is exactly what is created.
export const OBJECTIVE_KIND = 'kelvyron.web.objective-mandate';

export function objectiveBinding({ objectiveSha256, objectiveLength, budgetUsd, nonce, rpId, issuedAt, notAfter }) {
  return {
    v: 1, kind: OBJECTIVE_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter),
    action: 'run.autonomy', objective: { sha256: String(objectiveSha256), length: Number(objectiveLength) }, budgetUsd: budgetUsd == null ? null : Number(budgetUsd),
  };
}

export function isObjectiveBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === OBJECTIVE_KIND && b.action === 'run.autonomy'
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && b.objective && /^[a-f0-9]{64}$/.test(String(b.objective.sha256)) && Number.isInteger(b.objective.length)
    && (b.budgetUsd === null || (typeof b.budgetUsd === 'number' && Number.isFinite(b.budgetUsd))) && canonical(b).length <= 4096);
}

// Provider configuration changes from the web UI (API keys and non-secret provider settings) and
// project settings (PROJECT_SETTINGS, runtime/api/runtime-settings.mjs) are
// confirmed the same way. The binding never holds a key: only its SHA-256, its length and, for keys
// of 20 characters or more, its last 4 characters, which the page shows before the passkey prompt.
export const CONFIG_KIND = 'kelvyron.web.provider-config';
export const CONFIG_CHANGES = Object.freeze(['SET_KEY', 'REMOVE_KEY', 'SETTINGS', 'PROJECT_SETTINGS']);

export function configBinding({ change, nonce, rpId, issuedAt, notAfter }) {
  return { v: 1, kind: CONFIG_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter), change };
}

export function isConfigBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === CONFIG_KIND
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && b.change && typeof b.change === 'object' && CONFIG_CHANGES.includes(b.change.type) && canonical(b).length <= 8192);
}

// A deliverable version approved for publication from the web UI. The binding names the version by
// its record id, slug, version number and the SHA-256 of its content recorded when it was saved, plus
// the person's note: the passkey signs exactly that text, and a version changed since is refused.
export const DELIVERABLE_KIND = 'kelvyron.web.deliverable-approval';

export function deliverableBinding({ deliverable, note, nonce, rpId, issuedAt, notAfter }) {
  return {
    v: 1, kind: DELIVERABLE_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter),
    action: 'deliverable.approve',
    deliverable: { id: String(deliverable.id), slug: String(deliverable.slug), version: Number(deliverable.version), name: String(deliverable.name ?? ''), contentSha256: String(deliverable.contentHash) },
    note: String(note ?? ''),
  };
}

export function isDeliverableBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === DELIVERABLE_KIND && b.action === 'deliverable.approve'
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && b.deliverable && typeof b.deliverable === 'object' && /^[a-f0-9]{64}$/.test(String(b.deliverable.contentSha256)) && Number.isInteger(b.deliverable.version)
    && typeof b.note === 'string' && canonical(b).length <= 4096);
}

// The result of a task accepted by a person from the web UI, as "kelvyron task review --accept" does in
// a terminal. The binding names the result they read (the digest of its run, checks and changed
// files), how many changes of executable configuration it holds, what they read of these files on the
// page (read: how many, and the digest of their content then; null when they opened none), and their note.
export const TASK_REVIEW_KIND = 'kelvyron.web.task-review';

export function taskReviewBinding({ task, read = null, note, nonce, rpId, issuedAt, notAfter }) {
  return {
    v: 1, kind: TASK_REVIEW_KIND, rpId: String(rpId), nonce: String(nonce), issuedAt: String(issuedAt), notAfter: String(notAfter),
    action: 'task.accept', task: { id: String(task.id), title: String(task.title).slice(0, 300), resultSha256: String(task.resultSha256), sensitiveFiles: Number(task.sensitiveFiles) },
    read: read && { files: Number(read.files), sha256: String(read.sha256) }, note: String(note ?? ''),
  };
}

export function isTaskReviewBinding(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b) && b.v === 1 && b.kind === TASK_REVIEW_KIND && b.action === 'task.accept'
    && typeof b.nonce === 'string' && typeof b.rpId === 'string' && typeof b.notAfter === 'string' && typeof b.issuedAt === 'string'
    && b.task && typeof b.task === 'object' && /^[a-f0-9]{64}$/.test(String(b.task.resultSha256)) && Number.isInteger(b.task.sensitiveFiles)
    && (b.read === null || (typeof b.read === 'object' && Number.isInteger(b.read.files) && /^[a-f0-9]{64}$/.test(String(b.read.sha256))))
    && typeof b.note === 'string' && canonical(b).length <= 8192);
}
