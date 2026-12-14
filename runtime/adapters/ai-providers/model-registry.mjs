// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Model Registry: provider, model id, capabilities, context window, input/output types, tool and
// structured output support, cost (only when known), availability and configuration status.
// Data is either DECLARED (catalog or user config) or DISCOVERED (provider API). Unknown values
// stay null; they are never invented.
const CATALOG = {
  anthropic: [
    { id: 'claude-opus-5-5', tier: 'high', toolCalling: true, structuredOutput: true, inputTypes: ['text', 'image'] },
    { id: 'claude-sonnet-5-5', tier: 'medium', toolCalling: true, structuredOutput: true, inputTypes: ['text', 'image'] },
    { id: 'claude-haiku-5-5', tier: 'low', toolCalling: true, structuredOutput: true, inputTypes: ['text', 'image'] },
  ],
};
export const TIER_RANK = { low: 1, local: 1, medium: 2, unknown: 2, high: 3 };

export class ModelRegistry {
  constructor({ providers, config, state }) { this.providers = providers; this.config = config; this.state = state; this.discovered = new Map(); }

  declared(providerId) {
    const user = this.config.providers?.ai?.[providerId]?.models ?? [];
    const base = CATALOG[providerId] ?? [];
    const byId = new Map(base.map((m) => [m.id, { ...m, source: 'DECLARED' }]));
    for (const m of user) byId.set(m.id, { ...(byId.get(m.id) ?? {}), ...m, source: 'DECLARED' });
    return [...byId.values()];
  }

  async discover(providerId, { timeoutMs = 8000 } = {}) {
    const p = this.providers.get(providerId);
    if (!p) return [];
    try {
      const ctl = AbortSignal.timeout(timeoutMs);
      const models = await p.listModels({ signal: ctl });
      this.discovered.set(providerId, { at: new Date().toISOString(), models, error: null });
    } catch (e) {
      this.discovered.set(providerId, { at: new Date().toISOString(), models: [], error: e.message });
    }
    return this.discovered.get(providerId).models;
  }

  entries() {
    const out = [];
    for (const [pid, p] of this.providers) {
      const disc = this.discovered.get(pid);
      const declared = this.declared(pid);
      const ids = new Set([...declared.map((m) => m.id), ...(disc?.models ?? []).map((m) => m.id)]);
      for (const id of ids) {
        const d = declared.find((m) => m.id === id) ?? {};
        const f = disc?.models.find((m) => m.id === id) ?? {};
        if (f.embeddingOnly) continue;
        const caps = p.capabilities();
        out.push({
          provider: pid, id, tier: d.tier ?? f.tier ?? (p.remote ? 'unknown' : 'local'),
          contextWindow: d.contextWindow ?? f.contextWindow ?? null,
          inputTypes: d.inputTypes ?? ['text'], outputTypes: ['text', ...(caps.structuredOutput ? ['json'] : [])],
          toolCalling: d.toolCalling ?? f.toolCalling ?? (caps.toolCalling === true ? true : null),
          structuredOutput: Boolean(caps.structuredOutput),
          cost: d.pricing ? { inputPerMTokUsd: d.pricing.inputPerMTok, outputPerMTokUsd: d.pricing.outputPerMTok, source: 'user-config' } : null,
          remote: p.remote, configured: p.isConfigured(),
          availability: disc ? (disc.models.some((m) => m.id === id) ? 'AVAILABLE' : disc.error ? 'UNKNOWN' : 'NOT_LISTED') : 'UNKNOWN',
          source: d.source && f.id ? 'DECLARED+DISCOVERED' : f.id ? 'DISCOVERED' : 'DECLARED',
          testDouble: Boolean(caps.testDouble),
        });
      }
    }
    return out;
  }
}
