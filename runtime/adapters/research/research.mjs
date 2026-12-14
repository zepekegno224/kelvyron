// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Research adapters. Bootstrap never fabricates research. Two adapters exist:
//  - "manual-sources": sources recorded by a human (title, URL or reference, retrieval date, excerpt).
//  - "none": no research capability; research tasks produce a research plan instead of findings.
//  - "web": web-research.mjs, search and fetch with approval per host (EXTERNAL).
import { newId, now } from '../../core/util/ids.mjs';
import { BootstrapError } from '../../core/util/errors.mjs';
import { redact } from '../../security/secret-redaction.mjs';

export class SourceStore {
  constructor({ state, audit }) { this.state = state; this.audit = audit; }
  add({ title, url, reference, retrievedAt, excerpt, addedBy = 'human', limitations = '' }) {
    if (!title || !(url || reference) || !excerpt) throw new BootstrapError('VALIDATION', 'A source needs a title, a URL or reference, and a relevant excerpt');
    if (url && !/^https?:\/\//.test(url)) throw new BootstrapError('VALIDATION', 'URL must start with http:// or https://');
    const s = { id: newId('src'), title, url: url ?? null, reference: reference ?? url, retrievedAt: retrievedAt ?? now().slice(0, 10), excerpt: redact(excerpt), addedBy, limitations, createdAt: now() };
    this.state.put('sources', s);
    this.audit?.record('research.source.added', { id: s.id, title }, addedBy);
    return s;
  }
  list() { return this.state.list('sources'); }
  get(id) { return this.state.get('sources', id); }
}

const ADAPTERS = new Map();
export const registerResearchAdapter = (id, f) => ADAPTERS.set(id, f);

export function researchCapability({ sources, web }) {
  const n = sources.list().length;
  if (n) return { adapter: 'manual-sources', available: true, sources: n, detail: `${n} recorded sources` + (web ? `; ${web.capability().detail}` : '') };
  if (web) return { adapter: 'web', sources: 0, ...web.capability() };
  for (const [id, f] of ADAPTERS) { const a = f(); if (a.available) return { adapter: id, ...a }; }
  return { adapter: 'none', available: false, sources: 0, detail: 'No research provider configured and no sources recorded. Research tasks will output a research plan, not findings.' };
}

// Anti-fabrication check: sourced findings must cite a recorded source id with matching evidence.
export function checkFindingSources(findings, sources) {
  const problems = [];
  for (const [i, f] of (findings ?? []).entries()) {
    if (!['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING'].includes(f.level)) continue;
    const src = f.sourceId ? sources.get(f.sourceId) : null;
    if (!src) problems.push(`finding ${i} is ${f.level} but cites no recorded source (sourceId=${f.sourceId ?? 'missing'}); downgrade it or record the source`);
  }
  return problems;
}
