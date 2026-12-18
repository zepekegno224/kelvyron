// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// AI Service: the only path from the orchestrator to AI providers. Selects models, enforces
// authorization and budgets, redacts prompts, applies retry/fallback/escalation policy, validates
// output and records usage and audit events.
import { costPolicyOf, effortFor } from '../tuning.mjs';
import { ProviderError } from './base.mjs';
import { selectModels } from './model-selection.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { validate as schemaValidate } from '../../core/util/schema.mjs';
import { KelvyronError } from '../../core/util/errors.mjs';
import { envValue } from '../../core/util/env.mjs';
import { languageOf, runLanguage, writingRules } from '../../core/util/writing.mjs';

// Waits between retries; a cancellation ends the wait at once (the loop then stops).
const sleep = (ms, signal) => new Promise((r) => {
  const done = () => { clearTimeout(t); signal?.removeEventListener?.('abort', done); r(); };
  const t = setTimeout(done, ms);
  signal?.addEventListener?.('abort', done, { once: true });
});

export class AIService {
  constructor({ providers, registry, guard, audit, resources, config, logger, env = process.env, secrets = null, state = null }) {
    Object.assign(this, { providers, registry, guard, audit, resources, config, logger, env, secrets, state });
  }

  async refresh() { await Promise.all([...this.providers.keys()].map((id) => this.registry.discover(id))); }

  plan(requirements = {}) {
    return selectModels(this.registry.entries(), requirements, {
      order: this.config.providers?.ai?.order, preferredModel: this.config.providers?.ai?.preferredModel, costPolicy: costPolicyOf(this.config),
      allowTestDouble: envValue(this.env, 'ENABLE_SCRIPTED_PROVIDER') === '1',
    });
  }

  redactionEnv(chain = []) {
    if (!this.secrets) return this.env;
    for (const m of chain) { try { if (this.providers.get(m.provider)?.remote) this.providers.get(m.provider).key?.(); } catch { /* reported by the call itself */ } }
    const extra = Object.fromEntries(this.secrets.knownValues().map((v, i) => [`KELVYRON_STORED_API_KEY_${i}`, v]));
    return { ...this.env, ...extra };
  }

  // onAttempt: progress callback, called before each model attempt with
  // { phase: 'start', attempt, maxAttempts, provider, model, role } and after it with
  // { phase: 'end', ..., outcome, errorKind, error, issues, durationMs }. maxAttempts is an upper bound
  // (every model of the chain retried as often as allowed). A failing callback never stops the call.
  async invoke({ purpose, taskId, requirements = {}, system, messages, schema, maxTokens, temperature, validateOutput, escalate = true, maxRetries = 2, timeoutMs, signal, actor = 'orchestrator', onAttempt }) {
    if (!this.registry.discovered.size) await this.refresh();
    const sel = this.plan({ ...requirements, needsStructured: Boolean(schema) || requirements.needsStructured });
    if (!sel.primary) {
      throw new ProviderError('NOT_CONFIGURED', 'No configured and available AI provider satisfies the request. Configure an API key (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, XAI_API_KEY) or start Ollama with a pulled model.', { provider: 'none' });
    }
    const chain = [{ ...sel.primary, role: 'primary' }, ...(escalate ? sel.escalation.map((m) => ({ ...m, role: 'escalation' })) : []), ...sel.fallbacks.map((m) => ({ ...m, role: 'fallback' }))].filter((m, i, a) => a.findIndex((x) => x.provider === m.provider && x.id === m.id) === i).slice(0, 4);
    // Stored keys are not in the environment (they are fetched at call time): the keys of the
    // providers about to be called are fetched now so that a prompt can never carry one of them.
    const redactEnv = this.redactionEnv(chain);
    const safeMessages = messages.map((m) => ({ role: m.role, content: redactString(m.content, { env: redactEnv }) }));
    // Every AI call gets the writing rule (core/util/writing.mjs) after its own instructions: the
    // project language, else the language of the run the task belongs to.
    const rules = writingRules(languageOf(this.config) ?? (taskId ? runLanguage(this.state, { taskId }) : null));
    const safeSystem = redactString(system ? `${system}\n\n${rules}` : rules, { env: redactEnv });
    const attempts = [];
    // After an answer that was refused, the next attempt is told why (it was asked the same prompt
    // again before, so the same answer came back).
    let refused = null;
    const promptFor = () => (refused ? [...safeMessages.slice(0, -1), { ...safeMessages.at(-1), content: `${safeMessages.at(-1).content}\n\nYOUR PREVIOUS ANSWER WAS NOT ACCEPTED:\n${refused.map((i) => `- ${i}`).join('\n')}\nAnswer again with the whole JSON object, fixing these points.` }] : safeMessages);
    const maxAttempts = chain.length * (maxRetries + 1);
    const notify = (ev) => { try { onAttempt?.({ maxAttempts, ...ev }); } catch { /* progress reporting never breaks the call */ } };
    const cancelled = (provider) => new ProviderError('CANCELLED', `${purpose ?? 'request'} cancelled`, { provider });
    for (const model of chain) {
      if (signal?.aborted) throw cancelled(model.provider);
      const provider = this.providers.get(model.provider);
      // Effort for this task's complexity, when the provider has such a setting (runtime/adapters/tuning.mjs).
      const effort = effortFor(this.config.providers?.ai?.[model.provider], requirements.complexity, { id: model.provider, path: `providers.ai.${model.provider}` });
      this.resources?.checkBudget();
      // The task the call is for: an approval bound to that task (derived from the plan and
      // tasks approval, or the autonomy mandate of its run) is usable for it and nothing else.
      this.guard.authorize({ action: provider.remote ? 'ai.invoke.remote' : 'ai.invoke.local', target: `provider:${model.provider}`, ...(taskId ? { context: { taskId } } : {}) }, actor);
      const limit = this.resources?.limiter(`ai:${model.provider}`, this.config.providers?.ai?.[model.provider]?.maxConcurrent ?? (provider.remote ? 4 : 1));
      for (let retry = 0; retry <= maxRetries; retry++) {
        if (signal?.aborted) throw cancelled(model.provider);
        const started = Date.now();
        const attemptNo = attempts.length + 1;
        notify({ phase: 'start', attempt: attemptNo, provider: model.provider, model: model.id, role: model.role });
        const release = await limit?.acquire();
        let res; let error;
        try {
          res = await provider.generate({ model: model.id, system: safeSystem, messages: promptFor(), schema, maxTokens, temperature, timeoutMs: timeoutMs ?? this.config.resources?.taskTimeoutMs, signal, ...(effort ? { effort } : {}) });
        } catch (e) { error = e instanceof ProviderError ? e : new ProviderError('UNKNOWN', e.message, { provider: model.provider }); } finally { release?.(); }
        let validation = null;
        if (res) {
          const issues = [];
          if (schema) issues.push(...schemaValidate(schema, res.json));
          if (validateOutput) issues.push(...[].concat(validateOutput(res) ?? []));
          validation = issues.length ? { status: 'FAIL', issues: issues.slice(0, 10) } : { status: 'PASS' };
          if (issues.length) refused = issues.slice(0, 10).map((i) => redactString(String(i).slice(0, 500), { env: redactEnv }));
        }
        const outcome = error ? `error:${error.kind}` : validation.status === 'PASS' ? 'success' : 'invalid-output';
        this.resources?.record({ provider: model.provider, model: model.id, taskId, purpose, usage: res?.usage, pricing: model.cost, durationMs: Date.now() - started, outcome });
        this.audit?.record('provider.call', { provider: model.provider, model: model.id, taskId, purpose, outcome, attempt: attempts.length + 1, role: model.role, ...(effort ? { effort } : {}) }, actor);
        attempts.push({ provider: model.provider, model: model.id, role: model.role, outcome, error: error?.message, validation });
        notify({ phase: 'end', attempt: attemptNo, provider: model.provider, model: model.id, role: model.role, outcome, errorKind: error?.kind ?? (validation?.status === 'FAIL' ? 'INVALID_OUTPUT' : null), error: error?.message ?? null, issues: validation?.issues ?? [], durationMs: Date.now() - started });
        if (res && validation.status === 'PASS') return { ...res, attempts, escalated: model.role === 'escalation', fellBack: model.role === 'fallback', selection: { primary: `${sel.primary.provider}/${sel.primary.id}` } };
        if (error && error.kind === 'CANCELLED') throw error;
        if (error?.retryable && retry < maxRetries) { await sleep(Math.min(error.retryAfterMs ?? 500 * 2 ** retry, 10000), signal); continue; }
        if (!error && retry < Math.min(1, maxRetries)) continue; // one re-ask for invalid output, then escalate
        break;
      }
    }
    throw new KelvyronError('PROVIDER', `All model attempts failed for ${purpose ?? 'request'}`, { attempts });
  }
}
