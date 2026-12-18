// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Business workflows in the project language: a step with a French translation gets its task title,
// deliverable name and criteria in French when the project language is "fr" (seen live: a French
// marketing run delivered "Positioning Statement"), and the deliverable's Markdown view follows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, REPO, HUMAN } from '../helpers.mjs';
import { renderMarkdown, slugify } from '../../company/deliverables/deliverable-store.mjs';

const COMPANY = join(REPO, 'company', 'workflows');

async function setup(overrides = {}) {
  const t = tempDir();
  initRepo(t.dir, { 'README.md': '# app\n' });
  const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { companyOs: { enabled: true }, ...overrides });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { ...t, rt };
}

test('every step of the business workflows has a complete French translation', () => {
  for (const f of readdirSync(COMPANY).filter((x) => x.endsWith('.json'))) {
    const def = JSON.parse(readFileSync(join(COMPANY, f), 'utf8'));
    for (const s of def.tasks) {
      const fr = s.translations?.fr;
      assert.ok(fr?.title?.trim(), `${f} ${s.key}: title`);
      if (s.deliverable) assert.ok(fr.deliverable?.trim(), `${f} ${s.key}: deliverable`);
      assert.equal((fr.acceptanceCriteria ?? []).length, (s.acceptanceCriteria ?? []).length, `${f} ${s.key}: criteria`);
      assert.ok(!JSON.stringify(fr).includes('—'), `${f} ${s.key}: no em dash`);
    }
  }
});

test('a French project gets the tasks and deliverables of a business workflow in French; an English one is unchanged', async () => {
  const fr = await setup({ language: 'fr' });
  const en = await setup();
  try {
    const tasksOf = async (c) => { const r = await c.rt.orchestrator.plan('Faire connaître todo-md', { workflowId: 'marketing-strategy' }); return c.rt.tasks.list({ workflowRunId: r.run?.id ?? r.id ?? c.rt.state.get('project', 'current').activeWorkflowRun }); };
    const f = (await tasksOf(fr)).find((t) => t.workflowKey === 'positioning');
    assert.equal(f.title, 'Définir le positionnement et la stratégie de marque');
    assert.equal(f.deliverable, 'Énoncé de positionnement');
    assert.deepEqual(f.acceptanceCriteria, ['Livrable « Énoncé de positionnement » produit, avec un niveau de preuve pour chaque affirmation']);
    assert.match(f.objective, /^Définir le positionnement/);
    assert.equal(f.assignedAgent, 'growth-manager', 'the step itself does not change');
    const e = (await tasksOf(en)).find((t) => t.workflowKey === 'positioning');
    assert.equal(e.title, 'Define market positioning and brand strategy');
    assert.equal(e.deliverable, 'Positioning Statement');
  } finally { fr.cleanup(); en.cleanup(); }
});

test('the Markdown view of a deliverable follows the project language; slugs fold accents', async () => {
  const c = await setup({ language: 'fr' });
  try {
    const d = c.rt.deliverables.save({ name: 'Énoncé de positionnement', taskId: 'task-x', content: { summary: 'Résumé.', content: '## Cible\nLes développeurs.', assumptions: ['Un mainteneur'], findings: [{ statement: 'La demande est inconnue', level: 'UNKNOWN', confidence: 'low' }] }, producedBy: 'growth-manager via claude-code (read-only mission msn-abc-123)' });
    assert.equal(d.slug, 'enonce-de-positionnement');
    const md = readFileSync(join(c.rt.paths.base, d.files.markdown), 'utf8');
    for (const h of ['## Synthèse', '## Constats et niveaux de preuve', '| Constat | Niveau de preuve |', '| Inconnu | aucune | faible |', 'Statut: brouillon', 'Produit par: growth-manager via claude-code (mission en lecture seule msn-abc-123)', '## Hypothèses retenues', 'Tâche: task-x', '_Contenu généré.']) assert.ok(md.includes(h), h);
    for (const h of ['## Summary', 'Findings and evidence', '## Assumptions', 'Generated content', '| low |', 'DRAFT', 'read-only mission']) assert.ok(!md.includes(h), h);
    c.rt.deliverables.approve(d.id, HUMAN);
    assert.match(readFileSync(join(c.rt.paths.base, d.files.markdown), 'utf8'), /Statut: approuvé \(par /);
  } finally { c.cleanup(); }
  const en = renderMarkdown({ name: 'Plan', version: 1, taskId: 't', producedBy: 'a', status: 'DRAFT', content: { summary: 'S.', assumptions: ['A'], findings: [{ statement: 'X', level: 'UNKNOWN', confidence: 'low' }] } });
  assert.ok(en.includes('## Summary') && en.includes('## Assumptions') && en.includes('Status: DRAFT') && en.includes('| low |') && renderMarkdown({ name: 'P', version: 1, taskId: 't', producedBy: 'a via codex (read-only mission msn-1)', status: 'DRAFT', content: {} }).includes('a via codex (read-only mission msn-1)'), 'no language: English as before');
  assert.equal(slugify('Plan marketing'), 'plan-marketing');
});

test('a deliverable first saved under the former slug (accented letters dropped) keeps its versions', async () => {
  const c = await setup();
  try {
    c.rt.state.put('deliverables', { id: 'dlv-old', slug: 'nonc-du-probl-me', name: 'Énoncé du problème', version: 1, taskId: 't', status: 'DRAFT', createdAt: new Date().toISOString() });
    const d = c.rt.deliverables.save({ name: 'Énoncé du problème', taskId: 't2', content: { summary: 'v2' }, producedBy: 'agent' });
    assert.deepEqual([d.slug, d.version, d.previous], ['nonc-du-probl-me', 2, 'dlv-old']);
    assert.equal(c.rt.deliverables.save({ name: 'Énoncé neuf', taskId: 't3', content: { summary: 'x' }, producedBy: 'agent' }).slug, 'enonce-neuf');
  } finally { c.cleanup(); }
});
