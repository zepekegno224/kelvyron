// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Publication export of a deliverable (company/deliverables/export.mjs): the text is escaped, the
// document says nothing of how it was produced, the content must match the hash recorded when it
// was saved, an unapproved version is only exported as a marked working copy, and the logo must be
// a PNG or JPEG file inside the project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportDeliverable, exportSettings, markdownToHtml, renderExportHtml, stripLevelLabels } from '../../company/deliverables/export.mjs';
import { sha256 } from '../../runtime/core/util/ids.mjs';

const EM = '\u2014';
const CONTENT = {
  summary: 'Three months of launch work.',
  content: `# Launch plan\n\n## Positioning (RECOMMENDATION)\n**RECOMMENDATION ${EM} Goal:** reach developers. Demand is **UNKNOWN**.\n\n| Week | Action |\n|---|---|\n| 1 | Post ASSUMPTION |\n`,
  findings: [{ statement: 'Developers want governed agents', level: 'HYPOTHESIS', confidence: 'low', limitations: 'No interviews yet' }],
  assumptions: ['One maintainer'], recommendations: ['Start with one channel'], openQuestions: ['Which segment first?'], researchPlan: ['Interview ten developers'],
};
const REC = { id: 'dlv-1', slug: 'launch-plan', name: 'Launch plan', version: 2, taskId: 'task-secret-1', workflowRunId: 'wfr-secret-2', producedBy: 'agent:codex', status: 'DRAFT', createdAt: '2026-12-15T10:00:00.000Z' };

function project({ status = 'DRAFT', content = CONTENT, tamper = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kv-export-'));
  const base = join(root, '.kelvyron');
  mkdirSync(join(base, 'deliverables', REC.slug), { recursive: true });
  const rec = { ...REC, status, contentHash: sha256(JSON.stringify(content)), files: { json: join('deliverables', REC.slug, 'v2.json') } };
  const stored = tamper ? { ...content, summary: 'Changed by someone else.' } : content;
  writeFileSync(join(base, rec.files.json), JSON.stringify({ ...rec, content: stored }));
  return { paths: { root, base, workspaceDir: '.kelvyron' }, rec };
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')]);

test('Markdown is converted with every piece of text escaped, and only http(s) links become links', () => {
  const h = markdownToHtml('# T\n\nA <script>x()</script> [bad](javascript:alert(1)) [ok](https://example.org/a?b=1&c=2) **b** *i*\n\n- a\n  - b\n\n| x | y |\n|---|---|\n| <b> | 2 |\n\n```\n<tag>\n```');
  assert.ok(!h.includes('<script>'));
  assert.ok(h.includes('&lt;script&gt;'));
  assert.ok(!/href="javascript/.test(h));
  assert.ok(h.includes('<a href="https://example.org/a?b=1&amp;c=2">ok</a>'));
  assert.ok(h.includes('<ul><li>a<ul><li>b</li></ul></li></ul>'));
  assert.ok(h.includes('<td>&lt;b&gt;</td>'));
  assert.ok(h.includes('<pre><code>&lt;tag&gt;</code></pre>'));
});

test('evidence labels are taken out of the text, keeping its meaning; tables and code stay as written', () => {
  const out = stripLevelLabels(CONTENT.content);
  assert.ok(out.includes('## Positioning\n'));
  assert.ok(out.includes('**Goal:** reach developers. Demand is unknown.'));
  assert.ok(out.includes('| 1 | Post ASSUMPTION |'));
  assert.ok(stripLevelLabels('Demand is **UNKNOWN**.', 'fr').includes('inconnu'));
  assert.equal(stripLevelLabels('(ESTIMATE; basis: two posts a week)'), '(basis: two posts a week)');
  // A table cell holding only a label is shown in the document language (seen live in a financial model).
  assert.equal(stripLevelLabels('| ARPA | 150 EUR | ASSUMPTION |\n|---|---|---|\n| Ventes | **ESTIMATE** | UNKNOWN_PROJECT |', 'fr'), '| ARPA | 150 EUR | Supposition |\n|---|---|---|\n| Ventes | Estimation | UNKNOWN_PROJECT |');
});

test('the publication says nothing of how it was produced, has a strict CSP and no em dash', () => {
  const html = renderExportHtml({ deliverable: REC, content: CONTENT, settings: { organization: 'Acme', language: 'en' }, date: '15 December 2026' });
  for (const internal of ['task-secret-1', 'wfr-secret-2', 'agent:codex', 'KELVYRON', 'Generated content', 'DRAFT']) assert.ok(!html.includes(internal), internal);
  assert.ok(html.includes(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"`));
  assert.ok(!html.includes(EM));
  assert.ok(html.includes('<p class="org">Acme</p>'));
  assert.ok(html.includes('Annex: evidence and open points'));
  assert.ok(html.includes('<td>Developers want governed agents</td><td>Hypothesis</td><td>low</td>'));
  assert.ok(html.includes('Start with one channel'), 'recommendations stay in the body');
});

test('French labels, evidence inline (labels kept, no annex) and evidence none', () => {
  const fr = renderExportHtml({ deliverable: REC, content: CONTENT, settings: { language: 'fr' }, date: '15 décembre 2026' });
  assert.ok(fr.includes('<html lang="fr">'));
  assert.ok(fr.includes('Annexe : niveaux de preuve et points ouverts'));
  assert.ok(fr.includes('Synthèse'));
  assert.ok(fr.includes('<td>Hypothèse</td>'));
  const inline = renderExportHtml({ deliverable: REC, content: CONTENT, settings: { evidence: 'inline' }, date: 'x' });
  assert.ok(inline.includes('(RECOMMENDATION)'));
  assert.ok(!inline.includes('class="annex"'));
  const none = renderExportHtml({ deliverable: REC, content: CONTENT, settings: { evidence: 'none' }, date: 'x' });
  assert.ok(!none.includes('class="annex"'));
  assert.ok(!none.includes('(RECOMMENDATION)'));
});

test('export settings: the project language is the default, and a wrong value fails instead of being ignored', () => {
  assert.equal(exportSettings({ language: 'fr' }).language, 'fr');
  assert.equal(exportSettings({ language: 'fr', deliverables: { export: { language: 'en' } } }).language, 'en');
  assert.equal(exportSettings({}).language, 'en');
  assert.equal(exportSettings({}).requireApproval, true);
  assert.throws(() => exportSettings({ language: 'de' }), /language must be one of en, fr/);
  assert.throws(() => exportSettings({ deliverables: { export: { accentColor: 'red;}body{' } } }), /accentColor/);
  assert.throws(() => exportSettings({ deliverables: { export: { evidence: 'all' } } }), /evidence/);
});

test('an unapproved version is refused, or exported as a marked working copy with --draft', async () => {
  const { paths, rec } = project();
  await assert.rejects(exportDeliverable({ paths, config: {}, rec, format: 'html' }), (e) => e.code === 'CONFLICT' && /deliverable approve launch-plan --version 2/.test(e.message));
  const r = await exportDeliverable({ paths, config: {}, rec, format: 'html', draft: true });
  assert.equal(r.relative, join('.kelvyron', 'exports', 'launch-plan-v2-draft.html'));
  assert.ok(readFileSync(r.file, 'utf8').includes('Working draft, not approved'));
  const free = await exportDeliverable({ paths, config: { deliverables: { export: { requireApproval: false } } }, rec, format: 'html' });
  assert.equal(free.relative, join('.kelvyron', 'exports', 'launch-plan-v2.html'));
  assert.ok(!readFileSync(free.file, 'utf8').includes('Working draft'));
});

test('content changed in the workspace after it was saved is not exported', async () => {
  const { paths, rec } = project({ status: 'APPROVED', tamper: true });
  await assert.rejects(exportDeliverable({ paths, config: {}, rec, format: 'html' }), (e) => e.code === 'INTEGRITY' && /hash mismatch/.test(e.message));
  assert.ok(!existsSync(join(paths.base, 'exports')));
});

test('PDF: printed by Chrome (a stand-in here), or the HTML when no Chrome is found', async () => {
  const { paths, rec } = project({ status: 'APPROVED' });
  const fake = join(paths.root, 'fake-chrome.mjs');
  writeFileSync(fake, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nconst a = process.argv.find((x) => x.startsWith('--print-to-pdf='));\nif (!process.argv.includes('--headless=new') || !process.argv.some((x) => x.startsWith('--user-data-dir='))) process.exit(3);\nwriteFileSync(a.slice(15), '%PDF-1.7 fake');\n`);
  chmodSync(fake, 0o755);
  const pdf = await exportDeliverable({ paths, config: {}, rec, format: 'pdf', chrome: fake });
  assert.equal(pdf.format, 'pdf');
  assert.equal(readFileSync(pdf.file, 'latin1'), '%PDF-1.7 fake');
  const html = await exportDeliverable({ paths, config: {}, rec, format: 'pdf', chrome: null });
  assert.equal(html.format, 'html');
  assert.match(html.fallback, /No Chrome or Chromium/);
  const broken = join(paths.root, 'broken-chrome.mjs');
  writeFileSync(broken, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv.find((x) => x.startsWith('--print-to-pdf=')).slice(15), '<html>not a pdf');\n`);
  chmodSync(broken, 0o755);
  await assert.rejects(exportDeliverable({ paths, config: {}, rec, format: 'pdf', chrome: broken }), /did not produce a PDF/);
});

test('the logo: a PNG or JPEG inside the project, embedded; a link, a path outside or another type is refused', async () => {
  const { paths, rec } = project({ status: 'APPROVED' });
  writeFileSync(join(paths.root, 'logo.png'), PNG);
  const cfg = (logo) => ({ deliverables: { export: { logo } } });
  const r = await exportDeliverable({ paths, config: cfg('logo.png'), rec, format: 'html' });
  assert.ok(readFileSync(r.file, 'utf8').includes(`src="data:image/png;base64,${PNG.toString('base64')}"`));
  const outside = join(mkdtempSync(join(tmpdir(), 'kv-out-')), 'logo.png');
  writeFileSync(outside, PNG);
  symlinkSync(outside, join(paths.root, 'link.png'));
  await assert.rejects(exportDeliverable({ paths, config: cfg('link.png'), rec, format: 'html' }), /symbolic link/);
  await assert.rejects(exportDeliverable({ paths, config: cfg('../x.png'), rec, format: 'html' }), /leaves/);
  writeFileSync(join(paths.root, 'logo.svg'), '<svg onload="x()"/>');
  await assert.rejects(exportDeliverable({ paths, config: cfg('logo.svg'), rec, format: 'html' }), /only PNG and JPEG/);
});
