// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Publishing a deliverable: a person approves one version (human approver only, content checked
// against the hash recorded when it was saved), and only an approved version is exported without
// --draft. A project file that KELVYRON does not trust may choose the language and the look of an
// export, never whether an approval is required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tempDir, scriptedEnv, makeRuntime, cli, HUMAN } from '../helpers.mjs';
import { exportDeliverable } from '../../company/deliverables/export.mjs';
import { loadConfig } from '../../runtime/core/config/config.mjs';

const CONTENT = { summary: 'Plan for three months.', content: '## Channels\nOne channel first.', findings: [{ statement: 'Demand is unknown', level: 'UNKNOWN' }], assumptions: [], recommendations: ['Start small'], openQuestions: [], researchPlan: [] };

async function project() {
  const t = tempDir('bs-pub-');
  const env = scriptedEnv(t.dir, []);
  const rt = makeRuntime(t.dir, env);
  await rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const rec = rt.deliverables.save({ name: 'Launch Plan', taskId: 'task-1', workflowRunId: null, content: CONTENT, producedBy: 'agent:codex' });
  return { t, env, rt, rec };
}

test('only a human approver approves a version; the record, its copies and the audit say so; a new version is a draft again', async () => {
  const { t, rt, rec } = await project();
  try {
    assert.throws(() => rt.deliverables.approve(rec.id, { name: 'bot', channel: 'agent' }), /not a trusted/);
    assert.throws(() => rt.deliverables.approve(rec.id, { name: 'x', channel: 'cli-tty', kind: 'ai' }), /Only a human/);
    const r = rt.deliverables.approve(rec.id, HUMAN, { note: 'read and fine' });
    assert.equal(r.status, 'APPROVED');
    assert.equal(r.approvedBy, 'test-owner');
    assert.match(readFileSync(join(rt.paths.base, r.files.markdown), 'utf8'), /Status: APPROVED \(by test-owner, /);
    assert.equal(JSON.parse(readFileSync(join(rt.paths.base, r.files.json), 'utf8')).status, 'APPROVED');
    assert.ok(rt.audit.read({ type: 'deliverable.approved' }).some((e) => e.data?.id === rec.id && e.actor === 'test-owner'), 'audited');
    const out = await exportDeliverable({ paths: rt.paths, config: rt.config, rec: rt.deliverables.find('launch-plan'), format: 'html' });
    assert.equal(out.draft, false);
    assert.ok(existsSync(join(rt.paths.base, 'exports', 'launch-plan-v1.html')));
    const v2 = rt.deliverables.save({ name: 'Launch Plan', taskId: 'task-2', workflowRunId: null, content: { ...CONTENT, summary: 'Revised.' }, producedBy: 'agent:codex' });
    assert.equal(v2.status, 'DRAFT');
    assert.equal(rt.deliverables.find('launch-plan').version, 2);
    assert.equal(rt.deliverables.find('launch-plan', 1).status, 'APPROVED');
    assert.throws(() => rt.deliverables.find('launch-plan', 7), /has no version 7/);
  } finally { t.cleanup(); }
});

test('a version whose workspace copy changed after it was saved cannot be approved', async () => {
  const { t, rt, rec } = await project();
  try {
    const f = join(rt.paths.base, rec.files.json);
    const doc = JSON.parse(readFileSync(f, 'utf8'));
    doc.content.summary = 'Rewritten by someone else.';
    writeFileSync(f, JSON.stringify(doc));
    assert.throws(() => rt.deliverables.approve(rec.id, HUMAN), (e) => e.code === 'INTEGRITY' && /hash mismatch/.test(e.message));
    assert.equal(rt.deliverables.find('launch-plan').status, 'DRAFT');
  } finally { t.cleanup(); }
});

test('CLI: approve needs the trusted terminal; export refuses a draft, writes a marked working copy with --draft', async () => {
  const { t, env } = await project();
  try {
    const a = cli(['deliverable', 'approve', 'launch-plan'], { cwd: t.dir, env });
    assert.equal(a.code, 4, a.err);
    const refused = cli(['deliverable', 'export', 'launch-plan', '--format', 'html'], { cwd: t.dir, env });
    assert.equal(refused.code, 6, refused.err);
    assert.match(refused.err, /is not approved/);
    const draft = cli(['deliverable', 'export', '--draft', 'launch-plan', '--format', 'html', '--json'], { cwd: t.dir, env });
    assert.equal(draft.code, 0, draft.err);
    const data = JSON.parse(draft.out);
    assert.equal(data.draft, true);
    assert.match(readFileSync(data.file, 'utf8'), /Working draft, not approved/);
    assert.equal(cli(['deliverable', 'export', 'launch-plan', '--format', 'docx'], { cwd: t.dir, env }).code, 2);
  } finally { t.cleanup(); }
});

test('an untrusted project file may set the language and the look of an export, not whether approval is required', () => {
  const t = tempDir('bs-pub-cfg-');
  try {
    mkdirSync(join(t.dir, '.bootstrap', 'state'), { recursive: true });
    writeFileSync(join(t.dir, '.bootstrap', 'config.json'), JSON.stringify({ configVersion: '2.1', language: 'fr',
      deliverables: { export: { organization: 'Acme', accentColor: '#0F766E', evidence: 'none', language: 'en', logo: 'logo.png', requireApproval: false } } }));
    const { config, warnings, projectTrust } = loadConfig(t.dir, { env: { ...process.env, KELVYRON_HOME: `${t.dir}.home` } });
    assert.equal(projectTrust, 'untrusted');
    assert.equal(config.language, 'fr');
    assert.deepEqual({ ...config.deliverables.export }, { organization: 'Acme', logo: 'logo.png', accentColor: '#0F766E', language: 'en', evidence: 'none', requireApproval: true });
    assert.match(warnings.join('\n'), /deliverables\.export\.requireApproval/);
  } finally { t.cleanup(); }
});

test('an export is recorded on its version with its sha256: one entry per file name, at most eight, names checked', async () => {
  const { t, rt, rec } = await project();
  try {
    const out = await exportDeliverable({ paths: rt.paths, config: rt.config, rec, format: 'html', draft: true });
    assert.equal(out.name, 'launch-plan-v1-draft.html');
    assert.equal(out.sha256, createHash('sha256').update(readFileSync(out.file)).digest('hex'));
    rt.deliverables.recordExport(rec.id, out, 'test-owner');
    rt.deliverables.recordExport(rec.id, out, 'test-owner');
    let r = rt.state.get('deliverables', rec.id);
    assert.equal(r.exports.length, 1);
    assert.deepEqual({ ...r.exports[0], at: null }, { name: out.name, format: 'html', draft: true, bytes: out.bytes, sha256: out.sha256, at: null, by: 'test-owner' });
    assert.equal(r.contentHash, rec.contentHash, 'the content record is unchanged');
    for (let i = 1; i <= 10; i++) rt.deliverables.recordExport(rec.id, { ...out, name: `launch-plan-v${i}.pdf`, format: 'pdf' }, 'x');
    r = rt.state.get('deliverables', rec.id);
    assert.equal(r.exports.length, 8);
    assert.equal(r.exports.at(-1).name, 'launch-plan-v10.pdf');
    for (const name of ['../config.json', 'launch-plan-v1.exe', 'Launch-v1.pdf', 'launch-plan-v0.pdf']) assert.throws(() => rt.deliverables.recordExport(rec.id, { ...out, name }, 'x'), /Invalid export record/, name);
    assert.throws(() => rt.deliverables.recordExport(rec.id, { ...out, sha256: 'abc' }, 'x'), /Invalid export record/);
  } finally { t.cleanup(); }
});
