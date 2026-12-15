// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Company memory and knowledge: versioned entries with ownership, provenance, access scope and
// status. An entry is VERIFIED only by a person: a decision taken through a used approval (a gate),
// or "kelvyron knowledge verify" on a trusted channel (approver passphrase). Every other entry,
// whoever states it, enters as UNVERIFIED, and any change of its text makes it UNVERIFIED again.
import { newId, now } from '../../runtime/core/util/ids.mjs';
import { KelvyronError } from '../../runtime/core/util/errors.mjs';
import { redact } from '../../runtime/security/secret-redaction.mjs';

export const KNOWLEDGE_KINDS = ['company-profile', 'strategic-decision', 'product-decision', 'business-assumption', 'validated-finding', 'customer-insight', 'operating-procedure', 'financial-assumption', 'project-history'];

export class KnowledgeStore {
  constructor({ state, audit, approvals }) { this.state = state; this.audit = audit; this.approvals = approvals; }
  add({ kind, statement, provenance, owner = 'human-owner', access = 'project', references = [] }) {
    if (!KNOWLEDGE_KINDS.includes(kind)) throw new KelvyronError('VALIDATION', `Unknown knowledge kind ${kind}`);
    if (!statement) throw new KelvyronError('VALIDATION', 'statement is required');
    if (!provenance?.source) throw new KelvyronError('VALIDATION', 'provenance.source is required (human, ai, research)');
    const e = { id: newId('kn'), kind, statement: redact(statement), status: provenance.source === 'human' && provenance.approvalId ? 'VERIFIED' : 'UNVERIFIED', provenance, owner, access, references,
      version: 1, createdAt: now(), updatedAt: now(), history: [{ at: now(), version: 1, event: 'CREATED', by: provenance.by ?? provenance.source }] };
    this.state.put('knowledge', e);
    this.audit?.record('knowledge.added', { id: e.id, kind, status: e.status }, provenance.by ?? provenance.source);
    return e;
  }
  update(id, { statement, by }) {
    return this.state.update('knowledge', id, (e) => {
      if (e.status === 'DEPRECATED') throw new KelvyronError('CONFLICT', `${id} is deprecated`);
      e.history.push({ at: now(), version: e.version + 1, event: 'UPDATED', by, previous: e.statement });
      e.statement = redact(statement); e.version += 1; e.updatedAt = now();
      e.status = 'UNVERIFIED';
      return e;
    });
  }
  verify(id, approver) {
    this.approvals.assertTrusted(approver);
    return this.state.update('knowledge', id, (e) => { e.status = 'VERIFIED'; e.verifiedBy = approver.name; e.updatedAt = now(); e.history.push({ at: now(), version: e.version, event: 'VERIFIED', by: approver.name }); return e; });
  }
  deprecate(id, by, reason) {
    return this.state.update('knowledge', id, (e) => { e.status = 'DEPRECATED'; e.updatedAt = now(); e.history.push({ at: now(), version: e.version, event: 'DEPRECATED', by, reason }); return e; });
  }
  list(filter = {}) { return this.state.list('knowledge', (e) => (!filter.kind || e.kind === filter.kind) && (!filter.status || e.status === filter.status)); }
  facts() { return this.list({ status: 'VERIFIED' }); }
}
