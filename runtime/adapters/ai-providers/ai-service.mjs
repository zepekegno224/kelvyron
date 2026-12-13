// AI Service: the only path from the orchestrator to AI providers. Selects models, enforces
// authorization and budgets, redacts prompts, applies retry/fallback/escalation policy, validates
// output and records usage and audit events.
import { ProviderError } from './base.mjs';
import { selectModels } from './model-selection.mjs';
import { redactString } from '../../security/secret-redaction.mjs';
import { validate as schemaValidate } from '../../core/util/schema.mjs';
import { BootstrapError } from '../../core/util/errors.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class AIService {
  constructor({ providers, registry, guard, audit, resources, config, logger, env = process.env, secrets = null }) {
    Object.assign(this, { providers, registry, guard, audit, resources, config, logger, env, secrets });
  }

  async refresh() { await Promise.all([...this.providers.keys()].map((id) => this.registry.discover(id))); }

  plan(requirements = {}) {
    return selectModels(this.registry.entries(), requirements, {
      order: this.config.providers?.ai?.order, preferredModel: this.config.providers?.ai?.preferredModel,
      allowTestDouble: this.env.BOOTSTRAP_ENABLE_SCRIPTED_PROVIDER === '1',
    });
  }

  redactionEnv(chain = []) {
    if (!this.secrets) return this.env;
    for (const m of chain) { try { if (this.providers.get(m.provider)?.remote) this.providers.get(m.provider).key?.(); } catch { /* reported by the call itself */ } }
    const extra = Object.fromEntries(this.secrets.knownValues().map((v, i) => [`BOOTSTRAP_STORED_API_KEY_${i}`, v]));
    return { ...this.env, ...extra };
  }

  async invoke({ purpose, taskId, requirements = {}, system, messages, schema, maxTokens, temperature, validateOutput, escalate = true, maxRetries = 2, timeoutMs, signal, actor = 'orchestrator' }) {
    if (!this.registry.discovered.size) await this.refresh();
    const sel = this.plan({ ...requirements, needsStructured: Boolean(schema) || requirements.needsStructured });
    if (!sel.primary) {
      throw new ProviderError('NOT_CONFIGURED', 'No configured and available AI provider satisfies the request. Configure an API key (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY) or start Ollama with a pulled model.', { provider: 'none' });
    }
    const chain = [{ ...sel.primary, role: 'primary' }, ...(escalate ? sel.escalation.map((m) => ({ ...m, role: 'escalation' })) : []), ...sel.fallbacks.map((m) => ({ ...m, role: 'fallback' }))].filter((m, i, a) => a.findIndex((x) => x.provider === m.provider && x.id === m.id) === i).slice(0, 4);
    // Stored keys are not in the environment (they are fetched at call time): the keys of the
    // providers about to be called are fetched now so that a prompt can never carry one of them.
    const redactEnv = this.redactionEnv(chain);
    const safeMessages = messages.map((m) => ({ role: m.role, content: redactString(m.content, { env: redactEnv }) }));
    const safeSystem = system ? redactString(system, { env: redactEnv }) : undefined;
    const attempts = [];
    for (const model of chain) {
      const provider = this.providers.get(model.provider);
      this.resources?.checkBudget();
      this.guard.authorize({ action: provider.remote ? 'ai.invoke.remote' : 'ai.invoke.local', target: `provider:${model.provider}` }, actor);
      const limit = this.resources?.limiter(`ai:${model.provider}`, this.config.providers?.ai?.[model.provider]?.maxConcurrent ?? (provider.remote ? 4 : 1));
      for (let retry = 0; retry <= maxRetries; retry++) {
        const started = Date.now();
        const release = await limit?.acquire();
        let res; let error;
        try {
          res = await provider.generate({ model: model.id, system: safeSystem, messages: safeMessages, schema, maxTokens, temperature, timeoutMs: timeoutMs ?? this.config.resources?.taskTimeoutMs, signal });
        } catch (e) { error = e instanceof ProviderError ? e : new ProviderError('UNKNOWN', e.message, { provider: model.provider }); } finally { release?.(); }
        let validation = null;
        if (res) {
          const issues = [];
          if (schema) issues.push(...schemaValidate(schema, res.json));
          if (validateOutput) issues.push(...[].concat(validateOutput(res) ?? []));
          validation = issues.length ? { status: 'FAIL', issues: issues.slice(0, 10) } : { status: 'PASS' };
        }
        const outcome = error ? `error:${error.kind}` : validation.status === 'PASS' ? 'success' : 'invalid-output';
        this.resources?.record({ provider: model.provider, model: model.id, taskId, purpose, usage: res?.usage, pricing: model.cost, durationMs: Date.now() - started, outcome });
        this.audit?.record('provider.call', { provider: model.provider, model: model.id, taskId, purpose, outcome, attempt: attempts.length + 1, role: model.role }, actor);
        attempts.push({ provider: model.provider, model: model.id, role: model.role, outcome, error: error?.message, validation });
        if (res && validation.status === 'PASS') return { ...res, attempts, escalated: model.role === 'escalation', fellBack: model.role === 'fallback', selection: { primary: `${sel.primary.provider}/${sel.primary.id}` } };
        if (error && error.kind === 'CANCELLED') throw error;
        if (error?.retryable && retry < maxRetries) { await sleep(Math.min(error.retryAfterMs ?? 500 * 2 ** retry, 10000)); continue; }
        if (!error && retry < Math.min(1, maxRetries)) continue; // one re-ask for invalid output, then escalate
        break;
      }
    }
    throw new BootstrapError('PROVIDER', `All model attempts failed for ${purpose ?? 'request'}`, { attempts });
  }
}
