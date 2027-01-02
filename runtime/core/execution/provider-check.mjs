// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Are the providers there, and do they accept this computer? "kelvyron provider check" and the
// Providers page ask the same questions here: an AI provider lists its models (no prompt is sent, so
// nothing is billed), an agent CLI gives its version and its login status. The answer is kept in the
// project state: it is what the page shows until the next check.
import { redactString } from '../../security/secret-redaction.mjs';
import { loginEnds } from '../../security/provider-home.mjs';

/** The states of an AI provider that answered. Not a search in the text: UNHEALTHY contains HEALTHY. */
export const answered = (status) => status === 'HEALTHY' || status === 'DEGRADED';

async function aiRow(id, p) {
  let h;
  try { h = p.isConfigured() ? await p.health() : { status: 'NOT_CONFIGURED', detail: 'credentials not set' }; } catch (e) { h = { status: 'UNHEALTHY', detail: e.message }; }
  return { id, kind: 'ai', status: h.status, detail: h.detail, authenticated: p.remote && answered(h.status) ? true : null, login: null };
}

function agentRow(rt, id, p) {
  rt.missions.healthCache.delete(id); // a check looks now, not at the last minute
  const h = rt.missions.health(id);
  const status = h.usable ? 'AVAILABLE' : h.auth?.authenticated === false ? 'NOT_AUTHENTICATED' : 'UNAVAILABLE';
  const login = status === 'AVAILABLE' ? loginEnds(p, rt.env)[0] ?? null : null;
  return { id, kind: 'agent', status, detail: h.usable ? `${h.version}; auth: ${h.auth?.detail ?? 'unknown'}` : h.reason, authenticated: h.auth?.authenticated ?? null, login };
}

/** Checks every provider, the remote ones at the same time, and keeps the result. Returns the rows. */
export async function checkProviders(rt) {
  const ai = await Promise.all([...rt.aiProviders].map(([id, p]) => aiRow(id, p)));
  const rows = [...ai, ...[...rt.agentProviders].map(([id, p]) => agentRow(rt, id, p))]
    .map((r) => ({ ...r, detail: redactString(String(r.detail ?? '')).slice(0, 500) }));
  const at = new Date().toISOString();
  rt.state.transact(['providers'], (s) => {
    for (const r of rows) {
      s.providers[r.id] = { id: r.id, kind: r.kind, version: '1.0.0', capabilities: (r.kind === 'ai' ? rt.aiProviders : rt.agentProviders).get(r.id).capabilities(),
        configured: !/NOT_CONFIGURED|UNAVAILABLE/.test(r.status), health: { status: r.status, detail: r.detail, at, authenticated: r.authenticated, login: r.login } };
    }
  });
  return rows;
}
