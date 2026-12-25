// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The writing rule (no em dash) reaches every model that writes for KELVYRON: the prompt of every
// agent mission and the system prompt of every AI call, after the caller's own instructions; so
// does the project language when it is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WRITING_RULES, languageOf, languageRule, runLanguage, writingRules } from '../../runtime/core/util/writing.mjs';
import { missionPrompt } from '../../runtime/adapters/agent-providers/base.mjs';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';

const EM_DASH = '\u2014';

test('the writing rule forbids the em dash and offers replacements', () => {
  assert.ok(WRITING_RULES.includes(EM_DASH));
  assert.match(WRITING_RULES, /never use the em dash/);
});

test('every kind of agent mission is given the writing rule', () => {
  for (const kind of ['implementation', 'analysis', 'review']) {
    const prompt = missionPrompt({ id: 'msn-x', kind, title: 'T', objective: 'O', acceptanceCriteria: ['done'] });
    assert.ok(prompt.includes(WRITING_RULES), kind);
  }
});

test('every AI call is given the writing rule after its own system prompt, also without one', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', text: 'ok' }]));
    const provider = rt.aiProviders.get('scripted');
    const seen = [];
    const generate = provider.generate.bind(provider);
    provider.generate = (req) => { seen.push(req.system); return generate(req); };
    await rt.ai.invoke({ purpose: 'test', system: 'Own instructions.', messages: [{ role: 'user', content: 'hi' }] });
    await rt.ai.invoke({ purpose: 'test', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(seen[0], `Own instructions.\n\n${WRITING_RULES}`);
    assert.equal(seen[1], WRITING_RULES);
  } finally { t.cleanup(); }
});

test('the project language: every AI call and agent mission is asked to write in it; a wrong value fails the call', async () => {
  assert.equal(languageOf({}), null);
  assert.equal(languageRule(null), '');
  assert.match(languageRule('fr'), /write every text you produce .* in French\. Keep JSON field names, identifiers, enumerated values/);
  assert.throws(() => languageOf({ language: 'de' }), /language must be one of en, fr/);
  const prompt = missionPrompt({ id: 'msn-x', kind: 'analysis', title: 'T', objective: 'O', acceptanceCriteria: ['done'], language: 'fr' });
  assert.ok(prompt.includes(`- ${languageRule('fr')}`));
  assert.ok(!missionPrompt({ id: 'msn-y', kind: 'analysis', title: 'T', objective: 'O', acceptanceCriteria: ['done'] }).includes('Language rule'));
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', text: 'ok' }]), { language: 'fr' });
    const provider = rt.aiProviders.get('scripted');
    const seen = [];
    const generate = provider.generate.bind(provider);
    provider.generate = (req) => { seen.push(req.system); return generate(req); };
    await rt.ai.invoke({ purpose: 'test', system: 'Own instructions.', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(seen[0], `Own instructions.\n\n${writingRules('fr')}`);
    rt.config.language = 'de';
    await assert.rejects(rt.ai.invoke({ purpose: 'test', messages: [{ role: 'user', content: 'hi' }] }), /language must be one of en, fr/);
    assert.equal(seen.length, 1, 'nothing is sent with a wrong setting');
  } finally { t.cleanup(); }
});

test('the language of a run: an objective sent in French gets French texts when the project has no language; the project language wins', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', text: 'ok' }]));
    await rt.orchestrator.init({ name: 'lang-fixture' });
    const provider = rt.aiProviders.get('scripted');
    const seen = [];
    const generate = provider.generate.bind(provider);
    provider.generate = (req) => { seen.push(req.system); return generate(req); };
    const { run, tasks } = await rt.orchestrator.plan('Write a short guide', { language: 'fr' });
    assert.equal(rt.state.get('workflowRuns', run.id).language, 'fr');
    assert.equal(runLanguage(rt.state, { taskId: tasks[0].id }), 'fr');
    assert.equal(runLanguage(rt.state, { runId: run.id }), 'fr');
    await rt.ai.invoke({ purpose: 'test', taskId: tasks[0].id, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(seen.at(-1), writingRules('fr'), 'a call for a task of the run is asked to write in French');
    await rt.ai.invoke({ purpose: 'test', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(seen.at(-1), WRITING_RULES, 'a call for no task gets no language rule');
    // Without a language, or with an unknown one: nothing recorded, no rule.
    const plain = await rt.orchestrator.plan('Write another guide');
    assert.equal(rt.state.get('workflowRuns', plain.run.id).language, undefined);
    assert.equal(runLanguage(rt.state, { runId: plain.run.id }), null);
    const odd = await rt.orchestrator.plan('Write a third guide', { language: 'de' });
    assert.equal(rt.state.get('workflowRuns', odd.run.id).language, undefined);
    assert.equal(runLanguage(rt.state, { taskId: 'task-missing' }), null);
    assert.equal(runLanguage(null, { taskId: tasks[0].id }), null);
    // The project language wins over the one the person sent.
    rt.config.language = 'en';
    const en = await rt.orchestrator.plan('Write a fourth guide', { language: 'fr' });
    assert.equal(rt.state.get('workflowRuns', en.run.id).language, 'en');
    await rt.ai.invoke({ purpose: 'test', taskId: tasks[0].id, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(seen.at(-1), writingRules('en'), 'the project language wins for every task');
  } finally { t.cleanup(); }
});

test('the language of an objective written in French is recognised, anything doubtful is not', async () => {
  const { detectObjectiveLanguage } = await import('../../runtime/core/util/writing.mjs');
  assert.equal(detectObjectiveLanguage('Créer un petit outil en ligne de commande qui répartit une addition au restaurant, avec des tests et un README.'), 'fr');
  assert.equal(detectObjectiveLanguage('Écrire un guide pour les nouveaux utilisateurs et le publier dans le dossier docs.'), 'fr');
  assert.equal(detectObjectiveLanguage('Create a small command line tool that splits a restaurant bill, with tests and a README.'), null);
  assert.equal(detectObjectiveLanguage('Add a health endpoint'), null);
  assert.equal(detectObjectiveLanguage('tipcalc.js --people 3 --tip 15'), null);
  assert.equal(detectObjectiveLanguage('Create a tool for the cafe, with café, thé and crème features'), null, 'a few accents in an English text are not enough');
  assert.equal(detectObjectiveLanguage(''), null);
  assert.equal(detectObjectiveLanguage(undefined), null);
});

test('a run started without a language takes French from a French objective; --language and the project language win', async () => {
  const t = tempDir('bs-lang-detect-');
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, [{ match: '.', text: 'ok' }]));
    await rt.orchestrator.init({ name: 'lang-detect' });
    const fr = await rt.orchestrator.plan('Créer un petit outil qui répartit une addition avec des tests et un guide pour les utilisateurs');
    assert.equal(rt.state.get('workflowRuns', fr.run.id).language, 'fr');
    const sent = await rt.orchestrator.plan('Créer un petit outil qui répartit une addition avec des tests et un guide pour les utilisateurs', { language: 'en' });
    assert.equal(rt.state.get('workflowRuns', sent.run.id).language, 'en', 'the language sent with the objective wins over the guess');
    const en = await rt.orchestrator.plan('Create a small tool that splits a bill, with tests and a guide for the users');
    assert.equal(rt.state.get('workflowRuns', en.run.id).language, undefined);
    rt.config.language = 'en';
    const proj = await rt.orchestrator.plan('Créer un petit outil qui répartit une addition avec des tests et un guide pour les utilisateurs');
    assert.equal(rt.state.get('workflowRuns', proj.run.id).language, 'en', 'the project language wins');
  } finally { t.cleanup(); }
});

test('an independent review is told to try limit values and to question the decisions of the plan; other missions are not', () => {
  const prompt = (kind) => missionPrompt({ id: 'msn-x', kind, title: 'T', objective: 'O', acceptanceCriteria: ['done'] });
  assert.match(prompt('review'), /Try limit values/);
  assert.match(prompt('review'), /on the result the person gets: run the real command/);
  assert.ok(prompt('review').includes("`printf '...' | <command> /dev/stdin`"), 'a read-only reviewer is told how to give an input without creating a file');
  assert.match(prompt('review'), /Question the decisions of the plan\. Take one by one/);
  assert.match(prompt('review'), /Do not stop at the first problem/);
  assert.match(prompt('review'), /do not invent any/);
  for (const kind of ['agent', 'analysis', 'judgement']) assert.doesNotMatch(prompt(kind), /Try limit values|Question the decisions/);
});
