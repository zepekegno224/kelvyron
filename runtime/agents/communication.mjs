// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Structured agent communication. Messages are typed, validated and persisted; free text is only
// carried inside a typed envelope.
import { newId, now } from '../core/util/ids.mjs';
import { BootstrapError } from '../core/util/errors.mjs';
import { redact } from '../security/secret-redaction.mjs';

export const MESSAGE_TYPES = Object.freeze(['TASK_ASSIGNMENT', 'REQUEST', 'CONTEXT_REFERENCE', 'FINDING', 'DELIVERABLE', 'VALIDATION_RESULT', 'ESCALATION', 'DECISION']);
const REQUIRED = {
  TASK_ASSIGNMENT: ['taskId', 'acceptanceCriteria'], REQUEST: ['question'], CONTEXT_REFERENCE: ['ref'], FINDING: ['statement', 'level'],
  DELIVERABLE: ['deliverableId'], VALIDATION_RESULT: ['status'], ESCALATION: ['reason'], DECISION: ['decision', 'rationale'],
};

export class MessageBus {
  constructor({ state, audit }) { this.state = state; this.audit = audit; }
  send({ type, from, to, taskId = null, payload = {} }) {
    if (!MESSAGE_TYPES.includes(type)) throw new BootstrapError('VALIDATION', `Unknown message type ${type}`);
    for (const k of REQUIRED[type]) if (payload[k] === undefined) throw new BootstrapError('VALIDATION', `${type} message requires payload.${k}`);
    if (!from || !to) throw new BootstrapError('VALIDATION', 'Messages require from and to');
    const msg = { id: newId('msg'), type, from, to, taskId, payload: redact(payload), at: now() };
    this.state.put('messages', msg);
    if (type === 'DECISION' || type === 'ESCALATION') this.audit?.record(`agent.${type.toLowerCase()}`, { id: msg.id, from, to, taskId }, from);
    return msg;
  }
  inbox(agentId) { return this.state.list('messages', (m) => m.to === agentId).sort((a, b) => a.at.localeCompare(b.at)); }
  forTask(taskId) { return this.state.list('messages', (m) => m.taskId === taskId).sort((a, b) => a.at.localeCompare(b.at)); }
}
