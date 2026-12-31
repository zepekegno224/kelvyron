// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Versioned business deliverables linked to the task, workflow run, provider and evidence that
// produced them. Each version is stored as JSON (canonical) and rendered Markdown (view).
import { join } from 'node:path';
import { atomicWrite, atomicWriteJson, confinedWrite } from '../../runtime/core/util/fs.mjs';
import { newId, now, sha256 } from '../../runtime/core/util/ids.mjs';
import { KelvyronError } from '../../runtime/core/util/errors.mjs';
import { verifiedContent } from './export.mjs';
import { runLanguage } from '../../runtime/core/util/writing.mjs';

// Accents are folded ("Énoncé" gives "enonce"). legacySlug is the form used before: it dropped
// accented letters ("nonc"); a deliverable first saved under it keeps it (see save).
export const slugify = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'deliverable';
const legacySlug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'deliverable';

// The Markdown view in the project language (recorded on the deliverable when it is saved).
const MD = {
  en: { task: 'Task', run: 'Workflow run', none: 'none', by: 'Produced by', status: 'Status', approvedBy: 'by', summary: 'Summary', findings: 'Findings and evidence',
    columns: ['Statement', 'Evidence level', 'Source', 'Confidence', 'Limitations'], na: 'n/a', technologies: 'Technology choices', reason: 'Reason', setAside: 'Set aside', mustFix: 'To fix before use',
    assumptions: 'Assumptions', recommendations: 'Recommendations', openQuestions: 'Open questions', researchPlan: 'Research plan (research not yet performed)',
    footer: '_Generated content. Statements are not established company facts until verified by a human._',
    confidence: {}, statuses: {},
    levels: { VERIFIED_FACT: 'Verified fact', SOURCE_SUPPORTED_FINDING: 'Source-supported finding', ESTIMATE: 'Estimate', ASSUMPTION: 'Assumption', HYPOTHESIS: 'Hypothesis', RECOMMENDATION: 'Recommendation', UNKNOWN: 'Unknown' } },
  fr: { task: 'Tâche', run: 'Exécution du workflow', none: 'aucune', by: 'Produit par', status: 'Statut', approvedBy: 'par', summary: 'Synthèse', findings: 'Constats et niveaux de preuve',
    columns: ['Constat', 'Niveau de preuve', 'Source', 'Confiance', 'Limites'], na: 'n.d.', technologies: 'Choix techniques', reason: 'Raison', setAside: 'Écartés', mustFix: 'À corriger avant utilisation',
    assumptions: 'Hypothèses retenues', recommendations: 'Recommandations', openQuestions: 'Questions ouvertes', researchPlan: 'Recherches restant à faire',
    footer: "_Contenu généré. Ses affirmations ne sont pas des faits établis de l'entreprise tant qu'une personne ne les a pas vérifiées._",
    confidence: { low: 'faible', medium: 'moyenne', high: 'élevée' }, statuses: { DRAFT: 'brouillon', APPROVED: 'approuvé' },
    levels: { VERIFIED_FACT: 'Fait vérifié', SOURCE_SUPPORTED_FINDING: 'Appuyé par une source', ESTIMATE: 'Estimation', ASSUMPTION: 'Supposition', HYPOTHESIS: 'Hypothèse', RECOMMENDATION: 'Recommandation', UNKNOWN: 'Inconnu' } },
};

// "Produced by" as recorded (agent via provider, then the kind of run), its known parts translated.
const producedByText = (by, language) => (language === 'fr' ? String(by ?? '')
  .replace(/\(read-only mission ([\w-]+)\)/, '(mission en lecture seule $1)').replace(/\(revision\)$/, '(révision)') : by);

export function renderMarkdown(d) {
  const c = d.content;
  const t = MD[d.language] ?? MD.en;
  const lines = [`# ${d.name} (v${d.version})`, '', `${t.task}: ${d.taskId} | ${t.run}: ${d.workflowRunId ?? t.none} | ${t.by}: ${producedByText(d.producedBy, d.language)} | ${t.status}: ${t.statuses[d.status] ?? d.status}${d.approvedBy ? ` (${t.approvedBy} ${d.approvedBy}, ${d.approvedAt})` : ''}`, ''];
  if (c.summary) lines.push(`## ${t.summary}`, '', c.summary, '');
  if (c.content) lines.push(c.content, '');
  if (c.mustFix?.length) lines.push(`## ${t.mustFix}`, '', ...c.mustFix.map((a) => `- ${a}`), '');
  if (c.findings?.length) {
    lines.push(`## ${t.findings}`, '', `| ${t.columns.join(' | ')} |`, '|---|---|---|---|---|');
    for (const f of c.findings) lines.push(`| ${String(f.statement).replace(/\|/g, '/')} | ${t.levels[f.level] ?? f.level} | ${f.sourceId ? `${f.source ?? ''} ${f.reference ?? ''} (${f.retrievedAt ?? t.na})` : t.none} | ${t.confidence[f.confidence] ?? f.confidence ?? t.na} | ${f.limitations ?? ''} |`);
    lines.push('');
  }
  // A list the author already wrote as a section of the content is not added a second time (the
  // JSON keeps every field). The findings table is always added: it is the evidence record.
  const has = (re) => typeof c.content === 'string' && new RegExp(`^#{1,6}[^\\n]*(?<![\\p{L}\\p{N}])(?:${re})(?![\\p{L}\\p{N}])`, 'imu').test(c.content);
  if (c.technologies?.length && !has('technology choices|choix techniques')) lines.push(`## ${t.technologies}`, '', ...c.technologies.map((x) => `- **${x.name}**: ${x.purpose} ${t.reason}: ${x.reason}${x.alternatives?.length ? ` ${t.setAside}: ${x.alternatives.join(', ')}.` : ''}`), '');
  if (c.assumptions?.length && !has('assumptions|hypothèses')) lines.push(`## ${t.assumptions}`, '', ...c.assumptions.map((a) => `- ${a}`), '');
  if (c.recommendations?.length && !has('recommendations|recommandations')) lines.push(`## ${t.recommendations}`, '', ...c.recommendations.map((a) => `- ${a}`), '');
  if (c.openQuestions?.length && !has('open questions|questions ouvertes')) lines.push(`## ${t.openQuestions}`, '', ...c.openQuestions.map((a) => `- ${a}`), '');
  if (c.researchPlan?.length && !has('research plan|plan de recherche|recherches restant')) lines.push(`## ${t.researchPlan}`, '', ...c.researchPlan.map((a) => `- ${a}`), '');
  lines.push(t.footer, '');
  return lines.join('\n');
}

export class DeliverableStore {
  constructor({ state, paths, audit, approvals, language = null }) { this.state = state; this.paths = paths; this.audit = audit; this.approvals = approvals; this.language = MD[language] ? language : null; }
  save({ name, taskId, workflowRunId, content, producedBy, evidence = {} }) {
    const latest = (s) => this.state.list('deliverables', (d) => d.slug === s).sort((a, b) => b.version - a.version)[0];
    let slug = slugify(name);
    let prior = latest(slug);
    if (!prior && legacySlug(name) !== slug) { const old = latest(legacySlug(name)); if (old) { slug = old.slug; prior = old; } }
    const version = (prior?.version ?? 0) + 1;
    // The project language, else the language of the run (chosen by the person who started it).
    const lang = this.language ?? runLanguage(this.state, { runId: workflowRunId ?? null });
    const rec = { id: newId('dlv'), slug, name, version, taskId, workflowRunId: workflowRunId ?? null, producedBy, status: 'DRAFT', createdAt: now(), ...(lang ? { language: lang } : {}),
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
  /**
   * Records a publication export of a version (file name, format, size, sha256), so that the web
   * interface can offer it for download and check that the file is still the one written. The
   * latest export of each file name is kept, at most EXPORTS_KEPT per version.
   */
  recordExport(id, { name, format, draft, bytes, sha256: digest }, by) {
    if (!EXPORT_NAME.test(String(name)) || !/^[0-9a-f]{64}$/.test(String(digest))) throw new KelvyronError('VALIDATION', 'Invalid export record.');
    const entry = { name, format: format === 'html' ? 'html' : 'pdf', draft: draft === true, bytes: Number.isInteger(bytes) && bytes >= 0 ? bytes : null, sha256: digest, at: now(), by: String(by ?? 'human').slice(0, 120) };
    return this.state.update('deliverables', id, (d) => {
      const kept = (Array.isArray(d.exports) ? d.exports : []).filter((e) => e?.name !== name);
      d.exports = [...kept, entry].slice(-EXPORTS_KEPT);
      return d;
    });
  }
  list() { return this.state.list('deliverables').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  latest() { const m = new Map(); for (const d of this.list()) m.set(d.slug, d); return [...m.values()]; }
}
const EXPORTS_KEPT = 8;
/** exports/<slug>-v<N>[-draft].<pdf|html>, as exportDeliverable names it. */
export const EXPORT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?-v[1-9][0-9]{0,5}(?:-draft)?\.(?:pdf|html)$/;
const countLevels = (findings = []) => findings.reduce((a, f) => ({ ...a, [f.level]: (a[f.level] ?? 0) + 1 }), {});
