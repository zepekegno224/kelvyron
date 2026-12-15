// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cost tuning: which model and which effort a task gets, from its complexity (low, medium, high).
// The orchestrator gives every task a complexity from its type (a task's
// executionPolicy.modelRequirements.complexity overrides it). docs/provider-reference.md,
// "Cost: models, effort and cost policy".
//
//   Agent providers (Claude Code, Codex): providers.agents.<id>.models.<complexity>, else .model;
//     providers.agents.<id>.efforts.<complexity>, else .effort. Unset: the CLI's own default.
//   AI providers (direct API calls): the model is chosen by tier (model-selection.mjs, with
//     providers.ai.costPolicy); the effort is providers.ai.<id>.efforts.<complexity>, else .effort,
//     sent only to providers that have such a setting (Anthropic, OpenAI).
// A value that is not valid is an error, reported when the call or mission starts: a wrong cost
// setting is never ignored silently.
import { KelvyronError } from '../core/util/errors.mjs';

export const COMPLEXITIES = Object.freeze(['low', 'medium', 'high']);
export const COST_POLICIES = Object.freeze(['cheapest', 'balanced', 'best']);
// Starts with a letter or digit, so a model name is never read as a command-line option. Brackets
// are allowed for Claude Code variants such as "sonnet[1m]".
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,99}$/;
// Effort values each provider accepts (checked against the installed CLIs and the provider APIs).
export const EFFORT_LEVELS = Object.freeze({
  'claude-code': Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']), // claude --effort
  codex: Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']), // codex -c model_reasoning_effort
  anthropic: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']), // output_config.effort
  openai: Object.freeze(['minimal', 'low', 'medium', 'high']), // reasoning_effort (reasoning models)
});

export const normComplexity = (c) => (COMPLEXITIES.includes(c) ? c : 'medium');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const per = (settings, key, c) => (isObj(settings?.[`${key}s`]) && settings[`${key}s`][c] != null ? settings[`${key}s`][c] : settings?.[key] ?? null);

/** The effort for one complexity from a provider's settings, checked against what the provider accepts. */
export function effortFor(settings, complexity, { id, path }) {
  const c = normComplexity(complexity);
  const effort = per(settings, 'effort', c);
  if (effort == null) return null;
  const levels = EFFORT_LEVELS[id];
  if (!levels) throw new KelvyronError('VALIDATION', `${id} has no effort setting: remove ${path}.efforts and ${path}.effort`);
  if (!levels.includes(effort)) throw new KelvyronError('VALIDATION', `${path}.efforts.${c} (or ${path}.effort) must be one of ${levels.join(', ')}`);
  return effort;
}

/** Model and effort of an agent mission of this complexity. */
export function agentTuning(settings, complexity, { id }) {
  const c = normComplexity(complexity);
  const path = `providers.agents.${id}`;
  const model = per(settings, 'model', c);
  if (model != null && (typeof model !== 'string' || !MODEL_NAME.test(model))) {
    throw new KelvyronError('VALIDATION', `${path}.models.${c} (or ${path}.model) is not a valid model name (a letter or digit, then letters, digits and . _ : / @ [ ] -, at most 100 characters)`);
  }
  return { complexity: c, model, effort: effortFor(settings, c, { id, path }) };
}

/** The cost policy of model selection: cheapest, balanced (default) or best. */
export function costPolicyOf(config) {
  const p = config?.providers?.ai?.costPolicy ?? 'balanced';
  if (!COST_POLICIES.includes(p)) throw new KelvyronError('VALIDATION', `providers.ai.costPolicy must be one of ${COST_POLICIES.join(', ')}`);
  return p;
}
