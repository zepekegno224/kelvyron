// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// GET /usage (cycle 2.15): token and cost consumption from the usage ledger (ResourceManager), per
// provider, project, task, mission, model or day, with budgets against actuals.
//
// Numbers are never invented. A total is null ("not reported") when no call in the group reported
// that quantity. Two money figures are kept apart:
//   reportedCostUsd   what the provider itself reported (Claude Code reports total_cost_usd; on a
//                     subscription the CLI calls it an estimate, not a charge);
//   estimatedCostUsd  Bootstrap's estimate from reported tokens and user-configured pricing.
// Rows recorded before cycle 2.15 have no mission id, cache tokens or reported cost.
import { terminalText } from '../core/util/terminal.mjs';
import { redactString } from '../security/secret-redaction.mjs';
import { SETTINGS_LIMITS } from './provider-settings.mjs';

export const USAGE_LIMITS = Object.freeze({ defaultDays: 30, maxDays: 366, maxGroups: 200, maxRows: 200_000 });
export const GROUP_BY = Object.freeze(['day', 'provider', 'project', 'task', 'mission', 'model']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class UsageQueryError extends Error {}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
function parseDay(v, what) {
  if (!DATE.test(v)) throw new UsageQueryError(`${what} must be a date YYYY-MM-DD.`);
  const ms = Date.parse(`${v}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || dayOf(ms) !== v) throw new UsageQueryError(`${what} is not a valid date.`);
  return ms;
}

/** from and to are inclusive UTC days; default the last 30 days; at most 366 days. */
export function parseUsageQuery(searchParams, now = Date.now()) {
  for (const k of searchParams.keys()) if (!['from', 'to', 'groupBy', 'scope'].includes(k)) throw new UsageQueryError('Unknown query parameter (allowed: from, to, groupBy, scope).');
  for (const k of ['from', 'to', 'groupBy', 'scope']) if (searchParams.getAll(k).length > 1) throw new UsageQueryError(`${k} is given more than once.`);
  const groupBy = searchParams.get('groupBy') ?? 'day';
  if (!GROUP_BY.includes(groupBy)) throw new UsageQueryError(`groupBy must be one of ${GROUP_BY.join(', ')}.`);
  const toMs = searchParams.has('to') ? parseDay(searchParams.get('to'), 'to') : parseDay(dayOf(now), 'to');
  const fromMs = searchParams.has('from') ? parseDay(searchParams.get('from'), 'from') : toMs - (USAGE_LIMITS.defaultDays - 1) * 86_400_000;
  if (fromMs > toMs) throw new UsageQueryError('from must not be after to.');
  if ((toMs - fromMs) / 86_400_000 + 1 > USAGE_LIMITS.maxDays) throw new UsageQueryError(`The range is limited to ${USAGE_LIMITS.maxDays} days.`);
  const scope = searchParams.get('scope') ?? 'project';
  if (!['project', 'all'].includes(scope)) throw new UsageQueryError('scope must be project or all.');
  return { from: dayOf(fromMs), to: dayOf(toMs), fromMs, toEndMs: toMs + 86_400_000, groupBy, scope };
}

const round6 = (n) => Math.round(n * 1e6) / 1e6;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Totals of a set of ledger rows; null means no row reported that quantity. */
export function totals(rows) {
  const sum = (pick) => {
    let n = 0; let any = false;
    for (const r of rows) { const v = pick(r); if (v !== null) { n += v; any = true; } }
    return any ? n : null;
  };
  const reported = (r) => r.usageReported === true;
  const reportedCost = rows.filter((r) => num(r.reportedCostUsd) !== null).length;
  const estimated = rows.filter((r) => num(r.estimatedCostUsd) !== null).length;
  const usd = (pick) => { const v = sum(pick); return v === null ? null : round6(v); };
  return {
    calls: rows.length, failures: rows.filter((r) => r.outcome !== 'success').length,
    usageReportedCalls: rows.filter(reported).length, usageUnreportedCalls: rows.filter((r) => !reported(r)).length,
    inputTokens: sum((r) => (reported(r) ? num(r.inputTokens) : null)), outputTokens: sum((r) => (reported(r) ? num(r.outputTokens) : null)),
    cacheReadTokens: sum((r) => (reported(r) ? num(r.cacheReadTokens) : null)), cacheWriteTokens: sum((r) => (reported(r) ? num(r.cacheWriteTokens) : null)),
    reportedCostUsd: usd((r) => num(r.reportedCostUsd)), reportedCostCalls: reportedCost,
    estimatedCostUsd: usd((r) => num(r.estimatedCostUsd)), estimatedCostCalls: estimated,
  };
}

const level = (actual, cap) => (cap === null || actual === null ? 'none' : actual >= cap ? 'exceeded' : actual >= cap * SETTINGS_LIMITS.warnRatio ? 'warning' : 'ok');

// Not passed through redact(): its field-name rule would hide every *Tokens number. The only
// workspace text (task titles, ids) is redacted here, value by value.
// scope "all": sources lists every project the server knows ({ id, name, rt }); each row counts
// in the project that recorded it, and each project keeps its own budget.
export function usageReport(rt, q, env = process.env, sources = null) {
  const clean = (v) => redactString(terminalText(String(v)), { env }).slice(0, 120);
  const every = q.scope === 'all';
  const projectId = rt.paths.projectId;
  const from = every ? sources ?? [] : [{ id: projectId, name: null, rt }];
  const rows = [];
  const projectOf = new Map();
  const names = new Map();
  const perProject = [];
  let scanned = 0;
  for (const s of from) {
    let all; try { all = s.rt.state.list('usage'); } catch { continue; }
    names.set(s.id, s.name ?? s.id);
    const mine = [];
    const kept = [];
    for (const r of all) {
      if (++scanned > USAGE_LIMITS.maxRows) break;
      kept.push(r);
      const at = Date.parse(r?.at);
      if (Number.isFinite(at) && at >= q.fromMs && at < q.toEndMs) { rows.push(r); mine.push(r); projectOf.set(r, s.id); }
    }
    perProject.push({ s, all: kept, rows: mine });
  }
  const titles = new Map();
  if (q.groupBy === 'task') for (const { s } of perProject) { try { for (const t of s.rt.tasks.list()) titles.set(t.id, String(t.title ?? '')); } catch { /* titles are optional */ } }
  const keyOf = {
    day: (r) => String(r.at).slice(0, 10), provider: (r) => String(r.provider ?? 'unknown'), project: (r) => projectOf.get(r) ?? projectId,
    task: (r) => r.taskId ?? null, mission: (r) => r.missionId ?? null, model: (r) => String(r.model ?? 'unknown'),
  }[q.groupBy];
  const groups = new Map();
  for (const r of rows) { const k = keyOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  let list = [...groups.entries()].map(([key, rs]) => ({
    key: key === null ? null : clean(key),
    label: key === null ? (q.groupBy === 'mission' ? 'No mission (direct AI calls, or recorded before 2.15)' : 'No task') : clean(q.groupBy === 'task' ? titles.get(key) ?? key : q.groupBy === 'project' && every ? names.get(key) ?? key : key),
    ...totals(rs),
  }));
  if (q.groupBy === 'day') list.sort((a, b) => (a.key < b.key ? -1 : 1));
  else list.sort((a, b) => (b.reportedCostUsd ?? 0) + (b.estimatedCostUsd ?? 0) - ((a.reportedCostUsd ?? 0) + (a.estimatedCostUsd ?? 0)) || b.calls - a.calls);
  const truncated = list.length > USAGE_LIMITS.maxGroups;
  if (truncated) list = list.slice(0, USAGE_LIMITS.maxGroups);

  // Budgets. The project budget is enforced on the all-time estimated cost (ResourceManager.checkBudget);
  // per-mission caps are passed to the agent CLI and compared with the cost it reports.
  const budgets = [];
  const alerts = [];
  for (const { s, all, rows: mine } of perProject) {
    const subject = every ? clean(s.name ?? s.id) : projectId;
    const allTime = totals(all);
    const cap = typeof s.rt.config?.resources?.budgetUsd === 'number' ? s.rt.config.resources.budgetUsd : null;
    const b = {
      scope: 'project', subject, capUsd: cap, actualUsd: allTime.estimatedCostUsd, basis: 'estimated',
      reportedUsd: allTime.reportedCostUsd, level: level(allTime.estimatedCostUsd ?? (cap === null ? null : 0), cap),
      enforcement: cap === null ? 'none' : 'Bootstrap refuses new AI calls once the estimated all-time cost reaches the cap (soft limit; agent CLI costs are not estimates and are not counted)',
    };
    budgets.push(b);
    if (b.level === 'warning' || b.level === 'exceeded') alerts.push({ level: b.level, scope: 'project', subject, capUsd: cap, actualUsd: b.actualUsd, basis: 'estimated', message: b.level === 'exceeded' ? 'Project budget reached: new AI calls are refused.' : `Project budget at ${Math.round((b.actualUsd / cap) * 100)}% of the cap.` });
    for (const [id, p] of s.rt.agentProviders ?? []) {
      const c = Number(p.config?.maxBudgetUsd);
      if (!(Number.isFinite(c) && c > 0)) continue;
      const perMission = new Map();
      for (const r of mine) if (r.provider === id && r.missionId && num(r.reportedCostUsd) !== null) perMission.set(r.missionId, (perMission.get(r.missionId) ?? 0) + r.reportedCostUsd);
      // Across projects, a provider cap is listed only where a mission used it in the period.
      if (every && !perMission.size) continue;
      const top = [...perMission.values()].reduce((m, v) => Math.max(m, v), 0);
      const who = every ? `${subject}: ${id}` : id;
      budgets.push({ scope: 'mission', subject: who, capUsd: c, actualUsd: perMission.size ? round6(top) : null, basis: 'reported', reportedUsd: null, level: perMission.size ? level(top, c) : 'none', enforcement: 'per-mission cap passed to the agent CLI (provider-enforced soft cap; can be exceeded by about one model turn)' });
      for (const [missionId, v] of perMission) {
        const l = level(v, c);
        if (l === 'warning' || l === 'exceeded') alerts.push({ level: l, scope: 'mission', subject: clean(missionId), provider: id, ...(every ? { project: subject } : {}), capUsd: c, actualUsd: round6(v), basis: 'reported', message: l === 'exceeded' ? `Mission reached its ${id} budget cap.` : `Mission at ${Math.round((v / c) * 100)}% of its ${id} budget cap.` });
      }
    }
  }
  return {
    from: q.from, to: q.to, groupBy: q.groupBy, scope: every ? 'all' : 'project', projects: perProject.length, currency: 'USD', totals: totals(rows), groups: list, truncated,
    budgets, alerts: alerts.slice(0, 50),
    notes: [
      'null means not reported: no call in the group reported that quantity. Nothing is derived or guessed.',
      'reportedCostUsd is the cost the provider reported (Claude Code reports one; on a subscription it is an estimate, not a charge). estimatedCostUsd is computed by Bootstrap only from reported tokens and configured pricing.',
      'Rows recorded before cycle 2.15 have no mission id, cache tokens or reported cost. Days are UTC.',
      every ? `This report covers every project this server knows (${perProject.length}); each project keeps its own budget.` : 'This report covers one project: the one shown. Ask for every project with scope=all.',
    ],
  };
}
