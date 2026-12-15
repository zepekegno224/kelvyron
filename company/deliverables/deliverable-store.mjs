// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Versioned business deliverables linked to the task, workflow run, provider and evidence that
// produced them. Each version is stored as JSON (canonical) and rendered Markdown (view).
import { join } from 'node:path';
import { atomicWrite, atomicWriteJson } from '../../runtime/core/util/fs.mjs';
import { newId, now, sha256 } from '../../runtime/core/util/ids.mjs';

export const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'deliverable';
const LEVEL_LABEL = { VERIFIED_FACT: 'Verified fact', SOURCE_SUPPORTED_FINDING: 'Source-supported finding', ESTIMATE: 'Estimate', ASSUMPTION: 'Assumption', HYPOTHESIS: 'Hypothesis', RECOMMENDATION: 'Recommendation', UNKNOWN: 'Unknown' };

export function renderMarkdown(d) {
  const c = d.content;
  const lines = [`# ${d.name} (v${d.version})`, '', `Task: ${d.taskId} | Workflow run: ${d.workflowRunId ?? 'none'} | Produced by: ${d.producedBy} | Status: ${d.status}`, ''];
  if (c.summary) lines.push('## Summary', '', c.summary, '');
  if (c.content) lines.push(c.content, '');
  if (c.findings?.length) {
    lines.push('## Findings and evidence', '', '| Statement | Evidence level | Source | Confidence | Limitations |', '|---|---|---|---|---|');
    for (const f of c.findings) lines.push(`| ${String(f.statement).replace(/\|/g, '/')} | ${LEVEL_LABEL[f.level] ?? f.level} | ${f.sourceId ? `${f.source ?? ''} ${f.reference ?? ''} (${f.retrievedAt ?? 'n/a'})` : 'none'} | ${f.confidence ?? 'n/a'} | ${f.limitations ?? ''} |`);
    lines.push('');
  }
  // A list the author already wrote as a section of the content is not added a second time (the
  // JSON keeps every field). The findings table is always added: it is the evidence record.
  const has = (re) => typeof c.content === 'string' && new RegExp(`^#{1,6}[^\\n]*\\b${re}\\b`, 'im').test(c.content);
  if (c.assumptions?.length && !has('assumptions')) lines.push('## Assumptions', '', ...c.assumptions.map((a) => `- ${a}`), '');
  if (c.recommendations?.length && !has('recommendations')) lines.push('## Recommendations', '', ...c.recommendations.map((a) => `- ${a}`), '');
  if (c.openQuestions?.length && !has('open questions')) lines.push('## Open questions', '', ...c.openQuestions.map((a) => `- ${a}`), '');
  if (c.researchPlan?.length && !has('research plan')) lines.push('## Research plan (research not yet performed)', '', ...c.researchPlan.map((a) => `- ${a}`), '');
  lines.push('_Generated content. Statements are not established company facts until verified by a human._', '');
  return lines.join('\n');
}

export class DeliverableStore {
  constructor({ state, paths, audit }) { this.state = state; this.paths = paths; this.audit = audit; }
  save({ name, taskId, workflowRunId, content, producedBy, evidence = {} }) {
    const slug = slugify(name);
    const prior = this.state.list('deliverables', (d) => d.slug === slug).sort((a, b) => b.version - a.version)[0];
    const version = (prior?.version ?? 0) + 1;
    const rec = { id: newId('dlv'), slug, name, version, taskId, workflowRunId: workflowRunId ?? null, producedBy, status: 'DRAFT', createdAt: now(),
      previous: prior?.id ?? null, evidence: { ...evidence, levels: countLevels(content.findings) }, contentHash: sha256(JSON.stringify(content)),
      files: { json: join('deliverables', slug, `v${version}.json`), markdown: join('deliverables', slug, `v${version}.md`) } };
    atomicWriteJson(join(this.paths.base, rec.files.json), { ...rec, content });
    atomicWrite(join(this.paths.base, rec.files.markdown), renderMarkdown({ ...rec, content }));
    this.state.put('deliverables', rec);
    this.audit?.record('deliverable.saved', { id: rec.id, name, version, taskId }, producedBy);
    return rec;
  }
  list() { return this.state.list('deliverables').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  latest() { const m = new Map(); for (const d of this.list()) m.set(d.slug, d); return [...m.values()]; }
}
const countLevels = (findings = []) => findings.reduce((a, f) => ({ ...a, [f.level]: (a[f.level] ?? 0) + 1 }), {});
