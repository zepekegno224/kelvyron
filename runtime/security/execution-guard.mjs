// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Execution Guard: the single enforcement point for every classified operation. The Orchestrator,
// adapters, CLI and agent hooks all call check()/authorize() before acting.
import { BootstrapError } from '../core/util/errors.mjs';
import { classify, REQUIRES_APPROVAL, CLASSES } from './classification.mjs';

const NEVER_PREAUTHORIZABLE = new Set([CLASSES.DESTRUCTIVE]);

export class ExecutionGuard {
  // preAuthorized: actions the human owner exempted in the GLOBAL security config. Project config
  // cannot add to this list (see config loader). Destructive actions can never be pre-authorized.
  constructor({ approvals, audit, preAuthorized = [] }) {
    this.approvals = approvals; this.audit = audit;
    this.preAuthorized = new Set(preAuthorized.filter((a) => !NEVER_PREAUTHORIZABLE.has(classify(a))));
  }

  // requireBound: only approvals bound to this task/mission context count (used by the agent
  // approval broker, so an approval granted for something else can never be consumed by an agent).
  check({ action, target, environment = 'local', approvalId, context, requireBound = false }) {
    const cls = classify(action);
    if (!REQUIRES_APPROVAL.has(cls)) return { allowed: true, class: cls, reason: 'classification does not require approval' };
    if (this.preAuthorized.has(action)) return { allowed: true, class: cls, reason: 'pre-authorized by global security policy' };
    if (!target) return { allowed: false, class: cls, reason: 'protected operation requires a specific target' };
    const approval = this.approvals.findValid({ action, target, environment, context, requireBound }, approvalId);
    if (!approval) return { allowed: false, class: cls, reason: `no valid approval for ${action} on ${target} (${environment})` };
    return { allowed: true, class: cls, reason: `approved by ${approval.approver.name}`, approvalId: approval.id };
  }

  // Throws UNAUTHORIZED when not allowed. Consumes one approval use when an approval was required.
  authorize(op, actor = 'system') {
    const decision = this.check(op);
    this.audit?.record(decision.allowed ? 'guard.allowed' : 'guard.denied', { ...op, class: decision.class, reason: decision.reason }, actor);
    if (!decision.allowed) {
      throw new BootstrapError('UNAUTHORIZED', `Operation ${op.action} denied: ${decision.reason}`, { action: op.action, target: op.target, class: decision.class, hint: `bootstrap approval request ${op.action} ${op.target ?? '<target>'}` });
    }
    if (decision.approvalId) this.approvals.consume(decision.approvalId, actor);
    return decision;
  }
}
