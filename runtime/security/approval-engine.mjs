// Approval Engine: requests, grants, rejections, revocations, expiration, scope matching and history.
// Grants are only accepted through a trusted channel (an interactive terminal by default). An AI
// actor can request an approval but can never grant one.
import { BootstrapError } from '../core/util/errors.mjs';
import { newId, now } from '../core/util/ids.mjs';
import { classify } from './classification.mjs';
import { TERMINAL_UNSAFE } from '../core/util/terminal.mjs';

export const APPROVAL_STATUS = Object.freeze({ PENDING: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED', REVOKED: 'REVOKED', CONSUMED: 'CONSUMED' });
export const TRUSTED_CHANNELS = Object.freeze(['cli-tty']);
// The web channel (cycle 2.15): set only by the API server after a passkey step-up over the exact
// decision (runtime/api/server.mjs). Trusted unless security.web.decisions is false (global config).
export const WEB_CHANNEL = 'web-webauthn';
const MAX_EXPIRY_MIN = 7 * 24 * 60;
const VAGUE_TARGETS = new Set(['*', 'all', 'any', 'everything', 'go ahead', 'yes', 'ok', '']);

function required(obj, fields) {
  for (const f of fields) {
    if (typeof obj[f] !== 'string' || !obj[f].trim()) throw new BootstrapError('VALIDATION', `Approval field "${f}" is required and must be specific`);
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
    if (VAGUE_TARGETS.has(target.trim().toLowerCase())) throw new BootstrapError('VALIDATION', `Target "${target}" is too vague; an approval must name a specific target`);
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
    if (!approver || typeof approver.name !== 'string' || !approver.name) throw new BootstrapError('VALIDATION', 'Approver identity is required');
    if (approver.kind && approver.kind !== 'human') throw new BootstrapError('UNAUTHORIZED', 'Only a human can decide a protected approval');
    if (!this.trustedChannels.includes(approver.channel)) {
      throw new BootstrapError('UNAUTHORIZED', `Channel "${approver.channel}" is not a trusted approval channel (${this.trustedChannels.join(', ')})`);
    }
  }

  grant(id, { approver, expiresInMinutes = 60, maxUses = 1, constraints } = {}) {
    this.assertTrusted(approver);
    if (!(expiresInMinutes > 0 && expiresInMinutes <= MAX_EXPIRY_MIN)) throw new BootstrapError('VALIDATION', `Expiration must be between 1 and ${MAX_EXPIRY_MIN} minutes`);
    if (!(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= 100)) throw new BootstrapError('VALIDATION', 'maxUses must be an integer between 1 and 100');
    let remoteGrant = null;
    if (this.remote) {
      const pending = this.store.get(id);
      if (pending.status !== 'PENDING') throw new BootstrapError('CONFLICT', `Approval ${id} is ${pending.status}, not PENDING`);
      if (pending.integrity !== 'VALID') throw new BootstrapError('INTEGRITY', `Approval ${id} failed signature verification`);
      remoteGrant = this.remote.grant(pending, { expiresInMinutes, maxUses, approverName: approver.name, passphrase: approver.passphrase, webauthn: approver.webauthn });
    }
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new BootstrapError('NOT_FOUND', `Approval ${id} not found`);
      if (r.status !== 'PENDING') throw new BootstrapError('CONFLICT', `Approval ${id} is ${r.status}, not PENDING`);
      Object.assign(r, {
        status: 'APPROVED', approver: { name: approver.name, channel: approver.channel, kind: 'human' },
        decidedAt: now(), expiresAt: new Date(this.clock() + expiresInMinutes * 60000).toISOString(), maxUses, uses: 0,
        constraints: constraints ?? r.constraints,
      });
      if (remoteGrant) {
        if (!this.remote.verifyGrant({ ...r, daemonGrant: remoteGrant.token })) throw new BootstrapError('CONFLICT', `Approval ${id} changed while the daemon signed it`);
        Object.assign(r, { daemonGrant: remoteGrant.token, expiresAt: remoteGrant.payload.expiresAt, maxUses: remoteGrant.payload.maxUses, approver: { ...r.approver, daemonKeyId: remoteGrant.payload.keyId } });
      }
      r.history.push({ at: now(), event: 'APPROVED', by: approver.name, channel: approver.channel });
      return r;
    });
    this.audit?.record('approval.granted', { id, action: rec.action, target: rec.target, expiresAt: rec.expiresAt }, approver.name);
    return rec;
  }

  decide(id, status, { approver, reason = '' }) {
    this.assertTrusted(approver);
    // Daemon mode: a revocation is also recorded by the daemon, so the grant cannot be used again
    // even if the local record were restored from a copy.
    if (this.remote && status === 'REVOKED' && this.store.get(id).daemonGrant) this.remote.revoke(id, approver.passphrase, approver.webauthn);
    const rec = this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r) throw new BootstrapError('NOT_FOUND', `Approval ${id} not found`);
      if (status === 'REJECTED' && r.status !== 'PENDING') throw new BootstrapError('CONFLICT', `Cannot reject a ${r.status} approval`);
      if (status === 'REVOKED' && !['APPROVED', 'PENDING'].includes(r.status)) throw new BootstrapError('CONFLICT', `Cannot revoke a ${r.status} approval`);
      r.status = status; r.decidedAt = now();
      r.history.push({ at: now(), event: status, by: approver.name, reason });
      return r;
    });
    this.audit?.record(`approval.${status.toLowerCase()}`, { id, reason }, approver.name);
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
      if (cur.status !== 'APPROVED' || cur.integrity !== 'VALID') throw new BootstrapError('UNAUTHORIZED', `Approval ${id} is not usable`);
      receipt = this.remote.consume(cur);
    }
    return this.store.mutate((records) => {
      const r = records.find((x) => x.id === id);
      if (!r || r.status !== 'APPROVED') throw new BootstrapError('UNAUTHORIZED', `Approval ${id} is not usable`);
      if (Date.parse(r.expiresAt) <= this.clock()) throw new BootstrapError('UNAUTHORIZED', `Approval ${id} has expired`);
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

const sameContext = (a, b) => (a?.taskId ?? null) === (b?.taskId ?? null) && (a?.missionId ?? null) === (b?.missionId ?? null);
// A bound approval is only usable with the same task and mission. An unbound approval (requested by
// a human for a target) is usable by any caller presenting that exact action and target.
// Approval request fields are displayed to the human in the trusted terminal. Any control
// character (newline, carriage return, ANSI escape...) could forge prompt lines, so it is refused.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// Cycle 2.12 (audit A411-03): every character the terminal filter treats as unsafe (invisible format
// characters, Unicode tags...) is refused as well, so no requester text can hide words from the human.
const UNSAFE_ONE = new RegExp(TERMINAL_UNSAFE.source, 'v');
export function checkFields({ action, target, environment, scope, reason, requestedBy }) {
  if (!/^[a-z][a-z0-9_.-]{0,99}$/.test(String(action))) throw new BootstrapError('VALIDATION', 'Invalid action name');
  for (const [k, v, max] of [['target', target, 300], ['environment', environment, 50], ['scope', scope, 300], ['reason', reason, 1000], ['requestedBy', requestedBy, 120]]) {
    if (v == null) continue;
    const str = String(v);
    if (str.length > max) throw new BootstrapError('VALIDATION', `${k} is too long (max ${max} characters)`);
    if (CONTROL.test(str) || UNSAFE_ONE.test(str)) throw new BootstrapError('VALIDATION', `${k} contains control or formatting characters; refused`);
  }
}

function contextAllows(bound, ctx) {
  if (!bound) return true;
  if (bound.taskId && bound.taskId !== ctx?.taskId) return false;
  if (bound.missionId && bound.missionId !== ctx?.missionId) return false;
  return true;
}
