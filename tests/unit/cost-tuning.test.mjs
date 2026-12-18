// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cost tuning: model and effort by task complexity for agent missions (Claude Code, Codex), effort
// for direct API calls (Anthropic, OpenAI), and the cost policy of AI model selection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentTuning, effortFor, costPolicyOf, roleOf } from '../../runtime/adapters/tuning.mjs';
import { ClaudeCodeProvider } from '../../runtime/adapters/agent-providers/claude-code.mjs';
import { CodexProvider } from '../../runtime/adapters/agent-providers/codex.mjs';
import { AnthropicProvider } from '../../runtime/adapters/ai-providers/anthropic.mjs';
import { OpenAIProvider } from '../../runtime/adapters/ai-providers/openai.mjs';
import { selectModels } from '../../runtime/adapters/ai-providers/model-selection.mjs';
import { settingSpecs, normalizeSettings } from '../../runtime/api/provider-settings.mjs';
import { tempDir, scriptedEnv, makeRuntime } from '../helpers.mjs';

const TIERED = { models: { low: 'haiku', medium: 'sonnet', high: 'opus' }, efforts: { low: 'low', medium: 'medium', high: 'xhigh' } };
const mission = (complexity) => ({ id: 'msn-x', taskId: 'task-x', complexity, acceptanceCriteria: ['done'] });
const after = (args, flag) => { const i = args.indexOf(flag); return i < 0 ? null : args[i + 1]; };

const pick = (t) => ({ complexity: t.complexity, model: t.model, effort: t.effort });
test('agent tuning: per complexity, else the single model and effort, else nothing', () => {
  assert.deepEqual(pick(agentTuning(TIERED, 'high', { id: 'claude-code' })), { complexity: 'high', model: 'opus', effort: 'xhigh' });
  assert.deepEqual(pick(agentTuning(TIERED, 'low', { id: 'claude-code' })), { complexity: 'low', model: 'haiku', effort: 'low' });
  // Unknown or missing complexity: medium.
  assert.equal(agentTuning(TIERED, undefined, { id: 'claude-code' }).model, 'sonnet');
  assert.equal(agentTuning(TIERED, 'huge', { id: 'claude-code' }).model, 'sonnet');
  // A complexity without its own entry falls back to model / effort.
  assert.deepEqual(pick(agentTuning({ model: 'sonnet', effort: 'high', models: { high: 'opus' } }, 'low', { id: 'claude-code' })), { complexity: 'low', model: 'sonnet', effort: 'high' });
  assert.deepEqual(pick(agentTuning({}, 'high', { id: 'claude-code' })), { complexity: 'high', model: null, effort: null }, 'no role: nothing');
});

test('agent tuning by role: the strongest model judges and plans, a fast one brainstorms; settings first, then roles, then the built-in ones', () => {
  const m = (kind, taskType) => ({ kind, taskType, complexity: 'medium' });
  assert.equal(roleOf(m('judgement')), 'review'); assert.equal(roleOf(m('review')), 'review');
  assert.equal(roleOf(m('analysis', 'planning')), 'plan'); assert.equal(roleOf(m('analysis', 'breakdown')), 'plan');
  assert.equal(roleOf(m('analysis', 'analysis')), 'brainstorm'); assert.equal(roleOf(m('analysis', 'research')), 'write'); assert.equal(roleOf(m('analysis', 'document')), 'write');
  assert.equal(roleOf(m('implementation')), 'code'); assert.equal(roleOf(m('implementation', 'test-fix')), 'code');
  const cc = new ClaudeCodeProvider({ config: {}, env: {} });
  assert.deepEqual(['judgement', 'review'].map((k) => cc.tuning(m(k)).model), ['opus', 'opus']);
  assert.equal(cc.tuning(m('analysis', 'planning')).model, 'opus');
  assert.equal(cc.tuning(m('analysis', 'analysis')).model, 'haiku');
  assert.equal(cc.tuning(m('analysis', 'research')).model, 'sonnet');
  assert.equal(cc.tuning(m('implementation')).model, 'sonnet');
  assert.equal(cc.tuning(m('review')).modelSource, 'role-default');
  // roles replace the built-in ones one by one; a model set for a complexity or for all comes first.
  const roles = new ClaudeCodeProvider({ config: { roles: { brainstorm: 'sonnet' } }, env: {} });
  assert.equal(roles.tuning(m('analysis', 'analysis')).model, 'sonnet'); assert.equal(roles.tuning(m('analysis', 'analysis')).modelSource, 'role');
  assert.equal(roles.tuning(m('review')).model, 'opus');
  assert.equal(new ClaudeCodeProvider({ config: { model: 'sonnet', roles: { review: 'haiku' } }, env: {} }).tuning(m('review')).model, 'sonnet');
  // No built-in model for Codex (its models depend on the account); roles apply when set.
  assert.equal(new CodexProvider({ config: {}, env: { HOME: '/nonexistent' } }).tuning(m('review')).model, null);
  assert.equal(new CodexProvider({ config: { roles: { review: 'gpt-x' } }, env: { HOME: '/nonexistent' } }).tuning(m('review')).model, 'gpt-x');
  assert.throws(() => new ClaudeCodeProvider({ config: { roles: { review: '--bad' } }, env: {} }).tuning(m('review')), /roles\.review is not a valid model name/);
  assert.throws(() => new ClaudeCodeProvider({ config: { roles: 'opus' }, env: {} }).tuning(m('review')), /roles must be an object/);
});

test('agent tuning: a wrong value is an error, never ignored or passed as an option', () => {
  assert.throws(() => agentTuning({ models: { high: '--dangerously-skip-permissions' } }, 'high', { id: 'claude-code' }), /not a valid model name/);
  assert.throws(() => agentTuning({ model: 'a b' }, 'low', { id: 'codex' }), /not a valid model name/);
  assert.throws(() => agentTuning({ efforts: { high: 'ultra' } }, 'high', { id: 'claude-code' }), /must be one of low, medium, high, xhigh, max/);
  assert.throws(() => agentTuning({ effort: 'max' }, 'low', { id: 'codex' }), /must be one of none, minimal/);
  assert.throws(() => agentTuning({ effort: 'high' }, 'low', { id: 'custom-agent' }), /has no effort setting/);
  assert.equal(agentTuning({ model: 'sonnet[1m]' }, 'low', { id: 'claude-code' }).model, 'sonnet[1m]');
});

test('Claude Code: --model and --effort from the mission complexity; nothing when unset', () => {
  const p = new ClaudeCodeProvider({ config: TIERED, env: {} });
  const high = p.args(mission('high'), { cwd: '/w' });
  assert.equal(after(high, '--model'), 'opus'); assert.equal(after(high, '--effort'), 'xhigh');
  const low = p.args(mission('low'), { cwd: '/w' });
  assert.equal(after(low, '--model'), 'haiku'); assert.equal(after(low, '--effort'), 'low');
  // Nothing set: the built-in model of the role (a change: code), no effort.
  const plain = new ClaudeCodeProvider({ config: {}, env: {} }).args(mission('high'), { cwd: '/w' });
  assert.equal(after(plain, '--model'), 'sonnet'); assert.equal(after(plain, '--effort'), null);
  const off = new ClaudeCodeProvider({ config: { roles: false }, env: {} }).args(mission('high'), { cwd: '/w' });
  assert.equal(after(off, '--model'), null, 'roles: false turns the built-in models off');
  assert.deepEqual(p.tuningSupport().efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('Codex: -m and model_reasoning_effort from the mission complexity, also when a session is resumed', () => {
  const p = new CodexProvider({ config: { models: { medium: 'gpt-5.1-codex' }, efforts: { medium: 'low' } }, env: { HOME: '/nonexistent' } });
  const args = p.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' });
  assert.equal(after(args, '-m'), 'gpt-5.1-codex');
  assert.ok(args.includes('model_reasoning_effort="low"'));
  const resumed = p.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last', resumeSessionId: 'sess-1' });
  assert.equal(after(resumed, '-m'), 'gpt-5.1-codex'); assert.ok(resumed.includes('model_reasoning_effort="low"'));
  const plain = new CodexProvider({ config: {}, env: { HOME: '/nonexistent' } }).args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' });
  assert.equal(after(plain, '-m'), null); assert.ok(!plain.some((a) => a.startsWith('model_reasoning_effort')));
});

test('Codex: without a model set in KELVYRON, the model of the person\'s own Codex configuration (top level of config.toml, read only)', () => {
  // Seen live: the private CODEX_HOME of a mission has no config.toml, and the Codex default model
  // ("gpt-6.3-astra") was refused for a ChatGPT account, so every Codex mission failed.
  const t = tempDir('bs-codex-model-');
  try {
    const home = join(t.dir, 'codex-home'); mkdirSync(home);
    const cfg = join(home, 'config.toml');
    writeFileSync(cfg, 'model = "gpt-5.6-luna" # mine\nmodel_reasoning_effort = "medium"\n\n[profiles.fast]\nmodel = "other-model"\n');
    const before = readFileSync(cfg, 'utf8');
    const user = new CodexProvider({ config: {}, env: { CODEX_HOME: home } });
    assert.equal(after(user.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' }), '-m'), 'gpt-5.6-luna');
    assert.equal(after(user.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last', resumeSessionId: 's' }), '-m'), 'gpt-5.6-luna');
    assert.equal(readFileSync(cfg, 'utf8'), before, 'the person\'s file is not changed');
    // A model set in KELVYRON comes first.
    assert.equal(after(new CodexProvider({ config: { model: 'set-in-kelvyron' }, env: { CODEX_HOME: home } }).args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' }), '-m'), 'set-in-kelvyron');
    // Only the top level counts (not a profile), and a value that is not a model name is ignored.
    writeFileSync(cfg, '[profiles.fast]\nmodel = "other-model"\n');
    assert.equal(after(user.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' }), '-m'), null);
    writeFileSync(cfg, 'model = "--dangerously-bypass"\n');
    assert.equal(after(user.args(mission('medium'), { cwd: '/w', lastFile: '/tmp/last' }), '-m'), null);
  } finally { t.cleanup(); }
});

test('API effort: Anthropic output_config.effort and OpenAI reasoning_effort, only when set', () => {
  const msg = [{ role: 'user', content: 'hi' }];
  assert.deepEqual(new AnthropicProvider({ config: {}, env: {} }).buildBody({ model: 'claude-sonnet-5-5', messages: msg, effort: 'low' }).output_config, { effort: 'low' });
  assert.equal(new AnthropicProvider({ config: {}, env: {} }).buildBody({ model: 'claude-sonnet-5-5', messages: msg }).output_config, undefined);
  assert.equal(new OpenAIProvider({ config: {}, env: {} }).buildBody({ model: 'o-model', messages: msg, effort: 'high' }).reasoning_effort, 'high');
  assert.equal(new OpenAIProvider({ config: {}, env: {} }).buildBody({ model: 'o-model', messages: msg }).reasoning_effort, undefined);
  assert.equal(effortFor({ efforts: { high: 'max' } }, 'high', { id: 'anthropic', path: 'providers.ai.anthropic' }), 'max');
  assert.throws(() => effortFor({ effort: 'max' }, 'low', { id: 'openai', path: 'providers.ai.openai' }), /must be one of minimal, low, medium, high/);
  assert.throws(() => effortFor({ effort: 'low' }, 'low', { id: 'gemini', path: 'providers.ai.gemini' }), /gemini has no effort setting/);
});

test('cost policy: cheapest aims one tier lower, best one tier higher, balanced at the task complexity', () => {
  const models = [['opus', 'high'], ['sonnet', 'medium'], ['haiku', 'low']].map(([id, tier]) => ({ provider: 'anthropic', id, tier, configured: true, availability: 'AVAILABLE' }));
  const pick = (policy, complexity) => selectModels(models, { complexity }, { costPolicy: policy }).primary.id;
  assert.deepEqual(['low', 'medium', 'high'].map((c) => pick('balanced', c)), ['haiku', 'sonnet', 'opus']);
  assert.deepEqual(['low', 'medium', 'high'].map((c) => pick('cheapest', c)), ['haiku', 'haiku', 'sonnet']);
  assert.deepEqual(['low', 'medium', 'high'].map((c) => pick('best', c)), ['sonnet', 'opus', 'opus']);
  // A cheaper pick still has the stronger models to escalate to when its output fails validation.
  assert.deepEqual(selectModels(models, { complexity: 'medium' }, { costPolicy: 'cheapest' }).escalation.map((m) => m.id), ['sonnet', 'opus']);
  assert.equal(costPolicyOf({}), 'balanced');
  assert.throws(() => costPolicyOf({ providers: { ai: { costPolicy: 'free' } } }), /must be one of cheapest, balanced, best/);
});

test('runtime: task complexity by type (override in executionPolicy), cost policy and a wrong API effort reported', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const orc = rt.orchestrator;
    assert.equal(orc.complexityOf({ type: 'implementation' }), 'high');
    assert.equal(orc.complexityOf({ type: 'code-review' }), 'medium');
    assert.equal(orc.complexityOf({ type: 'document' }), 'low');
    assert.equal(orc.complexityOf({ type: 'implementation', executionPolicy: { modelRequirements: { complexity: 'low' } } }), 'low');
    assert.equal(orc.complexityOf({ type: 'implementation', executionPolicy: { modelRequirements: { complexity: 'extreme' } } }), 'high');
    // The scripted test provider has no effort setting: a configured effort is reported, not dropped.
    rt.config.providers.ai.scripted = { effort: 'high' };
    await assert.rejects(rt.ai.invoke({ purpose: 'test', requirements: { complexity: 'low' }, messages: [{ role: 'user', content: 'hi' }] }), /scripted has no effort setting/);
    delete rt.config.providers.ai.scripted;
    rt.config.providers.ai.costPolicy = 'free';
    assert.throws(() => rt.ai.plan({ complexity: 'low' }), /providers\.ai\.costPolicy must be one of/);
  } finally { t.cleanup(); }
});

test('web settings: cost policy, models and efforts by complexity, validated against each provider', () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const paths = new Set(settingSpecs(rt).map((s) => s.path));
    for (const p of ['providers.ai.costPolicy', 'providers.ai.anthropic.efforts.high', 'providers.ai.openai.efforts.low',
      'providers.agents.claude-code.models.high', 'providers.agents.claude-code.efforts.low', 'providers.agents.codex.models.medium', 'providers.agents.codex.efforts.high']) assert.ok(paths.has(p), p);
    assert.ok(!paths.has('providers.ai.gemini.efforts.low'), 'no effort setting for a provider without one');
    assert.deepEqual(normalizeSettings(rt, { 'providers.agents.claude-code.efforts.high': 'max', 'providers.agents.codex.models.low': 'gpt-5.1-codex-mini', 'providers.ai.costPolicy': 'cheapest' }),
      { 'providers.agents.claude-code.efforts.high': 'max', 'providers.agents.codex.models.low': 'gpt-5.1-codex-mini', 'providers.ai.costPolicy': 'cheapest' });
    assert.deepEqual(normalizeSettings(rt, { 'providers.agents.claude-code.efforts.high': null }), { 'providers.agents.claude-code.efforts.high': null });
    assert.throws(() => normalizeSettings(rt, { 'providers.agents.codex.efforts.high': 'max' }), /must be one of/);
    assert.throws(() => normalizeSettings(rt, { 'providers.agents.claude-code.models.high': '-x' }), /a letter or digit/);
    // A model per role, with the built-in model shown for Claude Code (none for Codex).
    const specs = settingSpecs(rt);
    const role = (id, r) => specs.find((s) => s.path === `providers.agents.${id}.roles.${r}`);
    assert.equal(role('claude-code', 'review').builtin, 'opus'); assert.equal(role('claude-code', 'brainstorm').builtin, 'haiku'); assert.equal(role('claude-code', 'code').builtin, 'sonnet');
    assert.equal(role('codex', 'review').builtin, null);
    assert.match(role('claude-code', 'review').label, /claude-code model for the review role \(reviews and the critic of a run\)/);
    assert.deepEqual(normalizeSettings(rt, { 'providers.agents.claude-code.roles.brainstorm': 'sonnet' }), { 'providers.agents.claude-code.roles.brainstorm': 'sonnet' });
    assert.throws(() => normalizeSettings(rt, { 'providers.agents.claude-code.roles.review': '--x' }), /a letter or digit/);
  } finally { t.cleanup(); }
});
