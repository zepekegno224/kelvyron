// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { runtime, requireArg, table } from './util.mjs';

export const providerCommands = {
  'provider list': {
    group: 'Providers', class: 'READ_ONLY', summary: 'List AI and agent execution providers with configuration status and capabilities', agentRoot: true, usage: 'bootstrap provider list',
    async run(ctx) {
      const rt = runtime(ctx);
      const ai = [...rt.aiProviders.values()].map((p) => p.describe()); const ag = [...rt.agentProviders.values()].map((p) => p.describe());
      return { data: { ai, agents: ag }, text: ['AI model providers:', table(ai.map((p) => ({ ...p, c: p.configured ? 'CONFIGURED' : 'NOT_CONFIGURED', caps: Object.entries(p.capabilities).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k}:${v}`)).join(' ') })), [['id', 'PROVIDER'], ['c', 'STATUS'], ['remote', 'REMOTE'], ['caps', 'CAPABILITIES']]),
        '', 'Agent execution providers:', table(ag.map((p) => ({ ...p, a: p.available ? 'AVAILABLE' : 'UNAVAILABLE' })), [['id', 'PROVIDER'], ['a', 'STATUS'], ['detail', 'DETAIL']])].join('\n') };
    },
  },
  'provider check': {
    group: 'Providers', class: 'READ_ONLY', summary: 'Health-check providers and discover models (network calls only to configured providers)', agentRoot: true, usage: 'bootstrap provider check [--json]',
    async run(ctx) {
      const rt = runtime(ctx);
      const rows = [];
      for (const [id, p] of rt.aiProviders) { const h = p.isConfigured() ? await p.health() : { status: 'NOT_CONFIGURED', detail: 'credentials not set' }; rows.push({ id, kind: 'ai', status: h.status, detail: h.detail }); if (h.status === 'HEALTHY' || h.status === 'DEGRADED') await rt.models.discover(id); }
      for (const [id] of rt.agentProviders) { const h = rt.missions.health(id); rows.push({ id, kind: 'agent', status: h.usable ? 'AVAILABLE' : (h.auth?.authenticated === false ? 'NOT_AUTHENTICATED' : 'UNAVAILABLE'), detail: h.usable ? `${h.version}; auth: ${h.auth?.detail ?? 'unknown'}` : h.reason }); }
      const models = rt.models.entries().filter((m) => m.configured);
      rt.state.transact(['providers'], (s) => { for (const r of rows) s.providers[r.id] = { id: r.id, kind: r.kind, version: '1.0.0', capabilities: (r.kind === 'ai' ? rt.aiProviders : rt.agentProviders).get(r.id).capabilities(), configured: !/NOT_CONFIGURED|UNAVAILABLE/.test(r.status), health: { status: r.status, detail: r.detail, at: new Date().toISOString() } }; });
      const sel = rt.ai.plan({ complexity: 'medium' });
      return { data: { providers: rows, models, selection: sel.primary ? `${sel.primary.provider}/${sel.primary.id}` : null }, text: [table(rows, [['id', 'PROVIDER'], ['kind', 'KIND'], ['status', 'STATUS'], ['detail', 'DETAIL']]), '', `Models (${models.length}):`, table(models.slice(0, 30).map((m) => ({ ...m, ctx: m.contextWindow ?? 'unknown', cost: m.cost ? 'configured' : 'unknown' })), [['provider', 'PROVIDER'], ['id', 'MODEL'], ['tier', 'TIER'], ['availability', 'AVAILABILITY'], ['ctx', 'CONTEXT'], ['cost', 'COST']]), '', `Default selection (medium): ${sel.primary ? `${sel.primary.provider}/${sel.primary.id}` : 'NONE: no configured provider is available'}`].join('\n') };
    },
  },
  'provider show': {
    group: 'Providers', class: 'READ_ONLY', summary: 'Show one agent execution provider: version, authentication and every capability (supported or not)', agentRoot: true, usage: 'bootstrap provider show ID',
    async run(ctx) {
      const rt = runtime(ctx); const id = requireArg(ctx.args[0], 'ID', this.usage);
      const p = rt.agentProviders.get(id);
      if (!p) return { data: null, text: `No agent provider ${id}`, exitCode: 5 };
      const d = p.describe(); const caps = Object.entries(d.capabilities).map(([k, v]) => ({ capability: k, supported: v.supported ? 'YES' : 'NO', how: v.via ?? v.reason ?? '' }));
      return { data: d, text: `${id}: ${d.available ? 'AVAILABLE' : 'UNAVAILABLE'} (${d.detail})\nAuthentication: ${d.auth?.detail ?? 'n/a'}\n${table(caps, [['capability', 'CAPABILITY'], ['supported', 'SUPPORTED'], ['how', 'HOW / WHY NOT']])}` };
    },
  },
  'ai ask': {
    group: 'Providers', class: 'EXTERNAL', summary: 'Send a prompt through the AI Service (selection, guard, redaction, usage tracking)', agentRoot: true, usage: 'bootstrap ai ask "prompt" [--provider ID] [--complexity low|medium|high] [--local]',
    async run(ctx) {
      const prompt = requireArg(ctx.args.join(' ').trim(), 'prompt', this.usage);
      const rt = runtime(ctx);
      const res = await rt.ai.invoke({ purpose: 'cli:ask', requirements: { provider: ctx.flags.provider, complexity: ctx.flags.complexity ?? 'low', localOnly: Boolean(ctx.flags.local) }, messages: [{ role: 'user', content: prompt }], maxTokens: 1024, actor: 'cli' });
      return { data: res, text: `${res.text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()}\n\n[${res.provider}/${res.model}; tokens in=${res.usage.inputTokens ?? 'n/a'} out=${res.usage.outputTokens ?? 'n/a'}${res.usage.reported ? '' : ' (not reported)'}]` };
    },
  },
  'usage': {
    group: 'Providers', class: 'READ_ONLY', summary: 'Usage and estimated cost per provider, model and task', agentRoot: true, usage: 'bootstrap usage',
    async run(ctx) { const u = runtime(ctx).resources.summary(); return { data: u, text: `${table(Object.entries(u.byProvider).map(([k, v]) => ({ k, ...v })), [['k', 'PROVIDER'], ['calls', 'CALLS'], ['failures', 'FAILED'], ['inputTokens', 'IN'], ['outputTokens', 'OUT'], ['unreportedCalls', 'NO_USAGE'], ['reportedCostUsd', 'REPORTED_USD'], ['estimatedCostUsd', 'EST_USD']])}\nReported by providers: $${u.reportedCostUsd} (${u.reportedCostCalls} call(s))\nEstimated by Bootstrap: $${u.estimatedCostUsd} (${u.uncostedCalls} call(s) without pricing)\n${u.note}` }; },
  },
};
