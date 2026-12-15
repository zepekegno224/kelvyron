// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Versioned business deliverables linked to the task, workflow run, provider and evidence that
// produced them. Each version is stored as JSON (canonical) and rendered Markdown (view).
import { join } from 'node:path';
import { atomicWrite, atomicWriteJson, confinedWrite } from '../../runtime/core/util/fs.mjs';
import { newId, now, sha256 } from '../../runtime/core/util/ids.mjs';
import { KelvyronError } from '../../runtime/core/util/errors.mjs';
import { verifiedContent } from './export.mjs';

export const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'deliverable';
const LEVEL_LABEL = { VERIFIED_FACT: 'Verified fact', SOURCE_SUPPORTED_FINDING: 'Source-supported finding', ESTIMATE: 'Estimate', ASSUMPTION: 'Assumption', HYPOTHESIS: 'Hypothesis', RECOMMENDATION: 'Recommendation', UNKNOWN: 'Unknown' };

export function renderMarkdown(d) {
  const c = d.content;
  const lines = [`# ${d.name} (v${d.version})`, '', `Task: ${d.taskId} | Workflow run: ${d.workflowRunId ?? 'none'} | Produced by: ${d.producedBy} | Status: ${d.status}${d.approvedBy ? ` (by ${d.approvedBy}, ${d.approvedAt})` : ''}`, ''];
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
  constructor({ state, paths, audit, approvals }) { this.state = state; this.paths = paths; this.audit = audit; this.approvals = approvals; }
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
  /** A version by slug: the given one, or the latest. */
  find(slug, version) {
    const all = this.state.list('deliverables', (d) => d.slug === slug).sort((a, b) => b.version - a.version);
    if (!all.length) throw new KelvyronError('NOT_FOUND', `No deliverable "${slug}" (see kelvyron deliverable list).`);
    const rec = version === undefined ? all[0] : all.find((d) => d.version === version);
    if (!rec) throw new KelvyronError('NOT_FOUND', `${slug} has no version ${version} (latest: ${all[0].version}).`);
    return rec;
  }
  /**
   * A person approves one version for publication (human approver, passphrase). Its content is
   * first checked against the hash recorded when it was saved: an approval covers the text that was
   * produced, never a file changed since. The JSON and Markdown copies are rewritten with the status.
   */
  approve(id, approver, { note = '' } = {}) {
    this.approvals.assertTrusted(approver);
    const current = this.state.get('deliverables', id);
    if (!current) throw new KelvyronError('NOT_FOUND', `No deliverable ${id}.`);
    if (current.status === 'APPROVED') return current;
    const content = verifiedContent(this.paths, current);
    const rec = this.state.update('deliverables', id, (d) => { d.status = 'APPROVED'; d.approvedBy = approver.name; d.approvedAt = now(); d.approvalNote = String(note).slice(0, 500); return d; });
    // The workspace is writable by agents: these copies are written without following a link.
    confinedWrite(this.paths.base, rec.files.json, `${JSON.stringify({ ...rec, content }, null, 2)}\n`);
    confinedWrite(this.paths.base, rec.files.markdown, renderMarkdown({ ...rec, content }));
    this.audit?.record('deliverable.approved', { id, slug: rec.slug, version: rec.version, contentHash: rec.contentHash }, approver.name);
    return rec;
  }
  list() { return this.state.list('deliverables').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  latest() { const m = new Map(); for (const d of this.list()) m.set(d.slug, d); return [...m.values()]; }
}
const countLevels = (findings = []) => findings.reduce((a, f) => ({ ...a, [f.level]: (a[f.level] ?? 0) + 1 }), {});
