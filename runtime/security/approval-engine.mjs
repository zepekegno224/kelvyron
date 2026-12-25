// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Approval Engine: requests, grants, rejections, revocations, expiration, scope matching and history.
// Grants are only accepted through a trusted channel (an interactive terminal by default). An AI
// actor can request an approval but can never grant one.
import { KelvyronError } from '../core/util/errors.mjs';
import { createHash } from 'node:crypto';
import { newId, now, canonical } from '../core/util/ids.mjs';
import { classify } from './classification.mjs';
import { TERMINAL_UNSAFE } from '../core/util/terminal.mjs';

export const APPROVAL_STATUS = Object.freeze({ PENDING: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED', REVOKED: 'REVOKED', CONSUMED: 'CONSUMED' });
export const TRUSTED_CHANNELS = Object.freeze(['cli-tty']);
// The web channel: set only by the API server after a passkey step-up over the exact
// decision (runtime/api/server.mjs). Trusted unless security.web.decisions is false (global config).
export const WEB_CHANNEL = 'web-webauthn';
const MAX_EXPIRY_MIN = 7 * 24 * 60;
// Derived agent.execute grants (objective delivery 2.0.0): the run's tasks and their retries.
export const DERIVED_EXPIRY_MIN = 7 * 24 * 60;
export const DERIVED_MAX_USES = 5;
const DAY_MIN = 24 * 60;
// Shared with the approval daemon (approverd.mjs), which applies the same table in daemon mode.
export const DERIVABLE = Object.freeze([
  { action: 'agent.execute', class: 'SENSITIVE', target: (t) => /^task:task-[A-Za-z0-9-]+$/.test(t), expiryMin: DERIVED_EXPIRY_MIN, maxUses: DERIVED_MAX_USES },
  { action: 'ai.invoke.remote', class: 'EXTERNAL', target: (t) => /^provider:[a-z0-9][a-z0-9_-]{0,40}$/.test(t), taskBound: true, expiryMin: DAY_MIN, maxUses: 10 },
  { action: 'decision.approve', class: 'SENSITIVE', target: (t, runId) => t.startsWith(`gate:${runId}:`), mandateOnly: true, agentsDecide: true, expiryMin: 60, maxUses: 1 },
  // Web research of a task of the run (the search host and the pages it returned), from the mandate
  // only: one host, bound to one task, one use, short-lived. Private addresses stay refused by the
  // research adapter unless the global setting allows them.
  { action: 'research.web', class: 'EXTERNAL', target: (t) => RESEARCH_HOST.test(t), taskBound: true, mandateOnly: true, expiryMin: 30, maxUses: 1 },
]);
// A host name or an IPv4 address, as URL.hostname gives it (lower case, no port).
const RESEARCH_HOST = /^host:(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
export const DERIVED_CHILDREN = 'agent.execute on one task, ai.invoke.remote for one task, a decision gate of the run, or web research of one task of the run';
const rule = (r) => DERIVABLE.find((d) => d.action === r.action) ?? {};
const VAGUE_TARGETS = new Set(['*', 'all', 'any', 'everything', 'go ahead', 'yes', 'ok', '']);

function required(obj, fields) {
  for (const f of fields) {
    if (typeof obj[f] !== 'string' || !obj[f].trim()) throw new KelvyronError('VALIDATION', `Approval field "${f}" is required and must be specific`);
  }
}

export class ApprovalEngine {
  // remote (optional): a RemoteApprover (security.approver.mode = "daemon"). Grants are then signed
  // by the separate approval daemon, verified here with its public key only, and every use is
  // counted by the daemon. Without it (the default) the engine works in-process as before.
  constructor({ store, audit, trustedChannels = TRUSTED_CHANNELS, clock = () => Date.now(), remote = null }) {
    this.store = store; this.audit = audit; this.trustedChannels = trustedChannels; this.clock = clock; this.remote = remote;
  }

  // context (optional) binds the approval to a task and/or mission: { taskId, missionId }. It is part
  // of the signed record, and a bound approval can only be used by an operation with the same context.
  request({ action, target, environment = 'local', scope, reason = '', requestedBy = 'system', constraints = {}, context = null }) {
    required({ action, target, environment, scope: scope ?? target }, ['action', 'target', 'environment', 'scope']);
    checkFields({ action, target, environment, scope, reason, requestedBy });
    if (VAGUE_TARGETS.has(target.trim().toLowerCase())) throw new KelvyronError('VALIDATION', `Target "${target}" is too vague; an approval must name a specific target`);
    const rec = this.store.mutate((records) => {
      const existing = records.find((r) => r.status === 'PENDING' && r.action === action && r.target === target && r.environment === environment && sameContext(r.context, context));
      if (existing) return existing;
      const r = {
        id: newId('apr'), status: 'PENDING', action, class: classify(action), target, environment, scope: scope ?? target,
        constraints, reason, requestedBy, requestedAt: now(), history: [{ at: now(), event: 'REQUESTED', by: requestedBy }],
        ...(context ? { context: { ...(context.taskId ? { taskId: String(context.taskId) } : {}), ...(context.missionId ? { missionId: String(context.missionId) } : {}) } } : {}),
      };
      records.push(r);
      return r;
    });
    this.audit?.record('approval.requested', { id: rec.id, action, target, environment }, requestedBy);
    return rec;
  }

  assertTrusted(approver) {
    if (!approver || typeof approver.name !== 'string' || !approver.name) throw new KelvyronError('VALIDATION', 'Approver identity is required');
    if (approver.kind && approver.kind !== 'human') throw new KelvyronError('UNAUTHORIZED', 'Only a human can decide a protected approval');
    if (!this.trustedChannels.includes(approver.channel)) {
      throw new KelvyronError('UNAUTHORIZED', `Channel "${approver.channel}" is not a trusted approval channel (${this.trustedChannels.join(', ')})`);
    }
  }

  grant(id, { approver, expiresInMinutes = 60, maxUses = 1, constraints } = {}) {
    this.assertTrusted(approver);
    if (!(expiresInMinutes > 0 && expiresInMinutes <= MAX_EXPIRY_MIN)) throw new KelvyronError('VALIDATION', `Expiration must be between 1 and ${MAX_EXPIRY_MIN} minutes`);
    if (!(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= 100)) throw new KelvyronError('VALIDATION', 'maxUses must be an integer between 1 and 100');
    let remoteGrant = null;
    if (this.remote) {
      const pending = this.store.get(id);
      if (pending.status !== 'PENDING') throw new KelvyronError('CONFLICT', `Approval ${id} is ${pending.status}, not PENDING`);
      if (pending.integrity !== 'VALID') throw new KelvyronError('INTEGRITY', `Approval ${id} failed signature verification`);
      remoteGrant = this.remote.grant(pending, { expiresInMinutes, maxUses, approverName: approver.name, passphrase: approver.passphrase, webauthn: approver.webauthn });
    }
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new KelvyronError('NOT_FOUND', `Approval ${id} not found`);
      if (r.status !== 'PENDING') throw new KelvyronError('CONFLICT', `Approval ${id} is ${r.status}, not PENDING`);
      Object.assign(r, {
        status: 'APPROVED', approver: { name: approver.name, channel: approver.channel, kind: 'human' },
        decidedAt: now(), expiresAt: new Date(this.clock() + expiresInMinutes * 60000).toISOString(), maxUses, uses: 0,
        constraints: constraints ?? r.constraints,
      });
      if (remoteGrant) {
        if (!this.remote.verifyGrant({ ...r, daemonGrant: remoteGrant.token })) throw new KelvyronError('CONFLICT', `Approval ${id} changed while the daemon signed it`);
        Object.assign(r, { daemonGrant: remoteGrant.token, expiresAt: remoteGrant.payload.expiresAt, maxUses: remoteGrant.payload.maxUses, approver: { ...r.approver, daemonKeyId: remoteGrant.payload.keyId } });
      }
      r.history.push({ at: now(), event: 'APPROVED', by: approver.name, channel: approver.channel });
      return r;
    });
    this.audit?.record('approval.granted', { id, action: rec.action, target: rec.target, expiresAt: rec.expiresAt }, approver.name);
    return rec;
  }

  // Derived grants: authority a human gave once, used by the orchestrator for the steps it covers.
  // Two parents, both granted by a human through a trusted channel, both bound to one run:
  // - the approval of the plan and its tasks (objective delivery 2.0.0):
  //   decision.approve on gate:<run>:plan-and-tasks-approval;
  // - the autonomy mandate ("let the agents decide"): run.autonomy on run:<run>, given when
  //   the objective is started, valid until it expires or is revoked (revoking it revokes every grant
  //   derived from it).
  // What a child may be (DERIVABLE below): agent.execute on one task, ai.invoke.remote on one
  // provider bound to one task, and, from the mandate only, decision.approve on a gate of that run
  // once the agents agreed (deliberation) and research.web on one host for one task of the run.
  // Never anything DESTRUCTIVE, no push, deploy or other external operation. In daemon mode the parent must carry a daemon grant and the daemon itself
  // signs the child (op "derive"), after checking the same table, that the parent is still valid in
  // its ledger and, for a gate decided by the agents, the digest of their deliberation; revoking the
  // parent in the daemon makes every child unusable there. The child keeps who approved, through
  // which channel, and the parent; audited approval.derived.
  grantDerived(id, { parentId, runId, by = 'orchestrator', deliberation = null }) {
    if (typeof runId !== 'string' || !/^run-[A-Za-z0-9-]+$/.test(runId)) throw new KelvyronError('UNAUTHORIZED', 'A derived grant needs the run it belongs to');
    const parent = this.store.get(parentId);
    if (parent.integrity !== 'VALID') throw new KelvyronError('INTEGRITY', `Approval ${parentId} failed signature verification`);
    // The parent must belong to this very run: a decision on one run never covers another.
    const kind = parent.action === 'decision.approve' && parent.target === `gate:${runId}:plan-and-tasks-approval` ? 'gate'
      : parent.action === 'run.autonomy' && parent.target === `run:${runId}` ? 'mandate' : null;
    if (!kind) throw new KelvyronError('UNAUTHORIZED', 'Only the approval of the plan and its tasks, or the autonomy mandate, of this run can cover its operations');
    const live = kind === 'gate' ? ['APPROVED', 'CONSUMED'].includes(parent.status) : parent.status === 'APPROVED' && Date.parse(parent.expiresAt) > this.clock();
    if (!live || parent.approver?.kind !== 'human' || parent.approver?.derivedFrom || !this.trustedChannels.includes(parent.approver.channel)) {
      throw new KelvyronError('UNAUTHORIZED', `Approval ${parentId} was not granted by a human through a trusted channel, or is no longer valid`);
    }
    if (this.remote && !this.remote.verifyGrant(parent)) throw new KelvyronError('UNAUTHORIZED', `Approval ${parentId} carries no valid grant of the approval daemon`);
    const checkChild = (r) => {
      if (r.status !== 'PENDING') throw new KelvyronError('CONFLICT', `Approval ${id} is ${r.status}, not PENDING`);
      const rl = DERIVABLE.find((d) => d.action === r.action);
      if (!rl || r.class !== rl.class || !rl.target(r.target, runId) || (rl.taskBound && !r.context?.taskId)) throw new KelvyronError('UNAUTHORIZED', `A derived grant only covers ${DERIVED_CHILDREN}`);
      if (rl.mandateOnly && kind !== 'mandate') throw new KelvyronError('UNAUTHORIZED', rl.agentsDecide ? 'Only the autonomy mandate lets the agents decide a gate' : `Only the autonomy mandate covers ${r.action}`);
      if (rl.agentsDecide && !(deliberation && typeof deliberation === 'object')) throw new KelvyronError('UNAUTHORIZED', 'A gate decided by the agents needs the record of their deliberation');
      return rl;
    };
    let remoteGrant = null;
    if (this.remote) {
      const pending = this.store.get(id);
      if (pending.integrity !== 'VALID') throw new KelvyronError('INTEGRITY', `Approval ${id} failed signature verification`);
      checkChild(pending);
      remoteGrant = this.remote.derive(pending, parent, { runId, deliberationSha256: deliberation ? deliberationDigest(deliberation) : null });
    }
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new KelvyronError('NOT_FOUND', `Approval ${id} not found`);
      const rule = checkChild(r);
      Object.assign(r, {
        status: 'APPROVED', approver: { name: parent.approver.name, channel: parent.approver.channel, kind: 'human', derivedFrom: parent.id, ...(rule.agentsDecide ? { decidedBy: 'agents' } : {}) },
        decidedAt: now(), expiresAt: new Date(this.clock() + rule.expiryMin * 60000).toISOString(), maxUses: rule.maxUses, uses: 0,
        ...(deliberation ? { deliberation } : {}),
      });
      if (remoteGrant) {
        if (!this.remote.verifyGrant({ ...r, daemonGrant: remoteGrant.token })) throw new KelvyronError('CONFLICT', `Approval ${id} changed while the daemon signed it`);
        Object.assign(r, { daemonGrant: remoteGrant.token, expiresAt: remoteGrant.payload.expiresAt, maxUses: remoteGrant.payload.maxUses, approver: { ...r.approver, daemonKeyId: remoteGrant.payload.keyId } });
      }
      r.history.push({ at: now(), event: 'APPROVED', by: parent.approver.name, channel: parent.approver.channel, derivedFrom: parent.id, ...(rule.agentsDecide ? { decidedBy: 'agents' } : {}) });
      return r;
    });
    this.audit?.record('approval.derived', { id, action: rec.action, target: rec.target, parent: parent.id, parentKind: kind, runId, approver: parent.approver.name, ...(rule(rec).agentsDecide ? { decidedBy: 'agents' } : {}), expiresAt: rec.expiresAt, maxUses: rec.maxUses }, by);
    return rec;
  }

  // The requester takes back a request it no longer needs (a plan sent back for changes: the new
  // version gets a new request). Only a PENDING request; it ends REVOKED with a WITHDRAWN event. It
  // removes authority, so no trusted channel is needed.
  withdraw(id, { by = 'orchestrator', reason = '' } = {}) {
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new KelvyronError('NOT_FOUND', `Approval ${id} not found`);
      if (r.status !== 'PENDING') throw new KelvyronError('CONFLICT', `Approval ${id} is ${r.status}, not PENDING`);
      r.status = 'REVOKED'; r.decidedAt = now(); r.withdrawn = true;
      r.history.push({ at: now(), event: 'WITHDRAWN', by, reason: String(reason).slice(0, 500) });
      return r;
    });
    this.audit?.record('approval.withdrawn', { id, reason: String(reason).slice(0, 200) }, by);
    return rec;
  }

  decide(id, status, { approver, reason = '' }) {
    this.assertTrusted(approver);
    // Daemon mode: a revocation is also recorded by the daemon, so the grant cannot be used again
    // even if the local record were restored from a copy.
    if (this.remote && status === 'REVOKED' && this.store.get(id).daemonGrant) this.remote.revoke(id, approver.passphrase, approver.webauthn);
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new KelvyronError('NOT_FOUND', `Approval ${id} not found`);
      if (status === 'REJECTED' && r.status !== 'PENDING') throw new KelvyronError('CONFLICT', `Cannot reject a ${r.status} approval`);
      if (status === 'REVOKED' && !['APPROVED', 'PENDING'].includes(r.status)) throw new KelvyronError('CONFLICT', `Cannot revoke a ${r.status} approval`);
      r.status = status; r.decidedAt = now();
      r.history.push({ at: now(), event: status, by: approver.name, reason });
      // Revoking a parent revokes what was derived from it (an autonomy mandate taken back).
      if (status === 'REVOKED') {
        for (const c of records) {
          if (c.approver?.derivedFrom === r.id && c.status === 'APPROVED') { c.status = 'REVOKED'; c.decidedAt = now(); c.history.push({ at: now(), event: 'REVOKED', by: approver.name, reason: `parent ${r.id} revoked` }); }
        }
      }
      return r;
    });
    this.audit?.record(`approval.${status.toLowerCase()}`, { id, reason }, approver.name);
    this.onRefused?.(rec);
    return rec;
  }
  reject(id, opts) { return this.decide(id, 'REJECTED', opts); }
  revoke(id, opts) { return this.decide(id, 'REVOKED', opts); }

  isUsable(r, { action, target, environment, context, requireBound = false }) {
    if (requireBound && !(r.context?.taskId && r.context.taskId === context?.taskId)) return false;
    // Daemon mode: a record without a grant that verifies against the pinned daemon key is unusable.
    if (this.remote && r.status === 'APPROVED') {
      const g = this.remote.verifyGrant(r);
      if (!g || Date.parse(g.expiresAt) <= this.clock() || r.expiresAt !== g.expiresAt || r.maxUses !== g.maxUses) return false;
    }
    return r.integrity !== 'TAMPERED' && r.status === 'APPROVED' && r.action === action && r.target === target
      && r.environment === environment && Date.parse(r.expiresAt) > this.clock() && r.uses < r.maxUses && contextAllows(r.context, context);
  }

  findValid(op, approvalId) {
    const all = this.store.all();
    const candidates = approvalId ? all.filter((r) => r.id === approvalId) : all;
    return candidates.find((r) => this.isUsable(r, { environment: 'local', ...op })) ?? null;
  }

  consume(id, usedBy) {
    // Daemon mode: the daemon counts the use first (fails closed when unreachable or exhausted).
    let receipt = null;
    if (this.remote) {
      const cur = this.store.get(id);
      if (cur.status !== 'APPROVED' || cur.integrity !== 'VALID') throw new KelvyronError('UNAUTHORIZED', `Approval ${id} is not usable`);
      receipt = this.remote.consume(cur);
    }
    return this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r || r.status !== 'APPROVED') throw new KelvyronError('UNAUTHORIZED', `Approval ${id} is not usable`);
      if (Date.parse(r.expiresAt) <= this.clock()) throw new KelvyronError('UNAUTHORIZED', `Approval ${id} has expired`);
      if (receipt) { r.uses = Math.max(r.uses, receipt.use - 1); }
      r.uses += 1;
      r.history.push({ at: now(), event: 'USED', by: usedBy });
      if (r.uses >= r.maxUses) r.status = 'CONSUMED';
      return r;
    });
  }

  list({ status } = {}) {
    const t = this.clock();
    return this.store.all().map((r) => (r.status === 'APPROVED' && Date.parse(r.expiresAt) <= t ? { ...r, status: 'EXPIRED' } : r))
      .filter((r) => !status || r.status === status);
  }
}

// What the daemon records of a deliberation: the SHA-256 of its canonical JSON (the record itself stays here).
export const deliberationDigest = (d) => createHash('sha256').update(canonical(d), 'utf8').digest('hex');
const sameContext = (a, b) => (a?.taskId ?? null) === (b?.taskId ?? null) && (a?.missionId ?? null) === (b?.missionId ?? null);
// A bound approval is only usable with the same task and mission. An unbound approval (requested by
// a human for a target) is usable by any caller presenting that exact action and target.
// Approval request fields are displayed to the human in the trusted terminal. Any control
// character (newline, carriage return, ANSI escape...) could forge prompt lines, so it is refused.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// A411-03: every character the terminal filter treats as unsafe (invisible format
// characters, Unicode tags...) is refused as well, so no requester text can hide words from the human.
const UNSAFE_ONE = new RegExp(TERMINAL_UNSAFE.source, 'v');
/**
 * Text from agents or models (a critic's summary, a task title from a breakdown) made fit for an
 * approval field: one line, every character checkFields refuses replaced by a space, at most max
 * characters. The checks themselves are unchanged: a requester's raw text is still refused.
 */
export function approvalText(s, max = 1000) {
  const t = String(s ?? '').replace(new RegExp(CONTROL.source, 'g'), ' ').replace(new RegExp(TERMINAL_UNSAFE.source, 'gv'), ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}
export function checkFields({ action, target, environment, scope, reason, requestedBy }) {
  if (!/^[a-z][a-z0-9_.-]{0,99}$/.test(String(action))) throw new KelvyronError('VALIDATION', 'Invalid action name');
  for (const [k, v, max] of [['target', target, 300], ['environment', environment, 50], ['scope', scope, 300], ['reason', reason, 1000], ['requestedBy', requestedBy, 120]]) {
    if (v == null) continue;
    const str = String(v);
    if (str.length > max) throw new KelvyronError('VALIDATION', `${k} is too long (max ${max} characters)`);
    if (CONTROL.test(str) || UNSAFE_ONE.test(str)) throw new KelvyronError('VALIDATION', `${k} contains control or formatting characters; refused`);
  }
}

function contextAllows(bound, ctx) {
  if (!bound) return true;
  if (bound.taskId && bound.taskId !== ctx?.taskId) return false;
  if (bound.missionId && bound.missionId !== ctx?.missionId) return false;
  return true;
}
