// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Project settings from the web UI (GET /settings, POST /settings/options then POST /settings): the
// closed list of project settings a person may change from the browser, and which agent roles are
// on. The same writes as "kelvyron mode set", "kelvyron config set" and "kelvyron agent
// activate|deactivate", confirmed with a passkey that signs the exact change.
//
// Not in the list, so never changed from the web UI: security settings, commands and anything
// executable (quality gates, agent CLI commands), network destinations and credential variables,
// the interaction model, storage, and deliverables.export.requireApproval / logo. Provider settings
// have their own page (runtime/api/provider-settings.mjs).
import { KelvyronError } from '../core/util/errors.mjs';
import { setProjectConfig } from '../core/config/config.mjs';

export const RUNTIME_SETTINGS_LIMITS = Object.freeze({ maxChangesPerRequest: 12, maxAgentsPerRequest: 40 });
const MODES = Object.freeze(['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE']);
const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
/** Agent states that count as "on" (activated); the others are off. */
const ON = new Set(['AVAILABLE', 'ASSIGNED', 'RUNNING', 'WAITING', 'REVIEW', 'COMPLETED', 'FAILED']);
/** An agent at work cannot be turned off: its task would lose its agent. */
const BUSY = new Set(['RUNNING', 'WAITING', 'REVIEW']);

/** The project settings the web UI may change, grouped by section, with their validation. */
export const PROJECT_SETTING_SPECS = Object.freeze([
  { path: 'mode', section: 'project', label: 'Operating mode', kind: 'choice', options: MODES },
  { path: 'language', section: 'project', label: 'Language of AI output and agent missions', kind: 'choice', options: ['en', 'fr'], nullable: true },
  { path: 'resources.maxRetries', section: 'execution', label: 'Retries after a failed task', kind: 'int', min: 0, max: 10 },
  { path: 'resources.taskTimeoutMs', section: 'execution', label: 'Task timeout (minutes)', kind: 'minutes', min: 1, max: 1440 },
  { path: 'deliverables.export.organization', section: 'deliverables', label: 'Organization on exported documents', kind: 'text', maxLength: 120, nullable: true },
  { path: 'deliverables.export.accentColor', section: 'deliverables', label: 'Accent color of exported documents', kind: 'color' },
  { path: 'deliverables.export.language', section: 'deliverables', label: 'Language of exported documents', kind: 'choice', options: ['en', 'fr'], nullable: true },
  { path: 'deliverables.export.evidence', section: 'deliverables', label: 'Evidence levels in exported documents', kind: 'choice', options: ['annex', 'inline', 'none'] },
].map(Object.freeze));

const get = (obj, path) => path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const specOf = (path) => PROJECT_SETTING_SPECS.find((s) => s.path === path) ?? null;

/** The value shown for a setting (minutes for the task timeout). */
function shown(spec, raw) {
  if (raw === undefined) return null;
  if (spec.kind === 'minutes') return Number.isFinite(raw) ? Math.round(raw / 60000) : null;
  return raw;
}

/** Validates one value; returns what is stored in the project config. */
export function checkProjectSetting(spec, value) {
  const bad = (m) => { throw new KelvyronError('VALIDATION', `${spec.label}: ${m}`); };
  if (value === null) { if (!spec.nullable) bad('a value is required.'); return null; }
  switch (spec.kind) {
    case 'choice': if (!spec.options.includes(value)) bad(`must be one of ${spec.options.join(', ')}.`); return value;
    case 'int': if (!Number.isInteger(value) || value < spec.min || value > spec.max) bad(`an integer from ${spec.min} to ${spec.max}.`); return value;
    case 'minutes': if (!Number.isInteger(value) || value < spec.min || value > spec.max) bad(`a whole number of minutes from ${spec.min} to ${spec.max}.`); return value * 60000;
    case 'color': if (typeof value !== 'string' || !COLOR.test(value)) bad('a color such as #1F6FEB.'); return value.toUpperCase();
    case 'text': {
      if (typeof value !== 'string') bad('must be text.');
      // One line of visible text: no control, format or bidirectional characters.
      const t = value.trim();
      if (!t || t.length > spec.maxLength || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(t)) bad(`one line of 1 to ${spec.maxLength} visible characters.`);
      return t;
    }
    default: return bad('not editable.');
  }
}

/** Agents of the project with whether they are on, and whether they may be turned off now. */
function agentRows(rt) {
  let list = []; try { list = rt.agents.list(); } catch { /* unreadable contracts: none listed */ }
  return list.map((a) => ({ id: a.id, name: a.name, domain: a.domain ?? null, custom: Boolean(a.custom), status: a.status, on: ON.has(a.status), busy: BUSY.has(a.status) }));
}

/** GET /settings: values of the editable settings, the agents, and whether the page can write. */
export function runtimeSettingsView(rt, { writable }) {
  return {
    settings: PROJECT_SETTING_SPECS.map((s) => ({ ...s, options: s.options ? [...s.options] : undefined, value: shown(s, get(rt.config, s.path)) })),
    agents: agentRows(rt),
    writable: writable.ok, notWritableReason: writable.ok ? null : writable.reason,
    note: 'Saved in the project configuration, as kelvyron config set and kelvyron mode set do. Security settings, commands, network destinations and the interaction model are changed in a terminal only.',
  };
}

/**
 * Normalizes a requested change: { type: 'PROJECT_SETTINGS', values: { path: value }, agents: { id: true|false } }.
 * The result is what the passkey signs, and what is applied.
 */
export function normalizeProjectChange(rt, change) {
  if (!change || typeof change !== 'object' || Array.isArray(change) || change.type !== 'PROJECT_SETTINGS') throw new KelvyronError('VALIDATION', 'change.type must be PROJECT_SETTINGS.');
  const values = change.values ?? {}; const agents = change.agents ?? {};
  for (const [name, o] of [['values', values], ['agents', agents]]) if (!o || typeof o !== 'object' || Array.isArray(o)) throw new KelvyronError('VALIDATION', `${name} must be an object.`);
  const ve = Object.entries(values); const ae = Object.entries(agents);
  if (!ve.length && !ae.length) throw new KelvyronError('VALIDATION', 'Nothing to change.');
  if (ve.length > RUNTIME_SETTINGS_LIMITS.maxChangesPerRequest) throw new KelvyronError('VALIDATION', `At most ${RUNTIME_SETTINGS_LIMITS.maxChangesPerRequest} settings per change.`);
  if (ae.length > RUNTIME_SETTINGS_LIMITS.maxAgentsPerRequest) throw new KelvyronError('VALIDATION', `At most ${RUNTIME_SETTINGS_LIMITS.maxAgentsPerRequest} agents per change.`);
  const outValues = {};
  for (const [path, v] of ve.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const spec = specOf(path);
    if (!spec) throw new KelvyronError('VALIDATION', 'A setting is not editable from the web UI (security settings, commands and network destinations are changed in a terminal).');
    checkProjectSetting(spec, v);
    outValues[path] = v;
  }
  const rows = new Map(agentRows(rt).map((a) => [a.id, a]));
  const outAgents = {};
  for (const [id, on] of ae.sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!AGENT_ID.test(id) || !rows.has(id)) throw new KelvyronError('VALIDATION', `Unknown agent ${String(id).slice(0, 80)}.`);
    if (typeof on !== 'boolean') throw new KelvyronError('VALIDATION', `Agent ${id}: true to turn it on, false to turn it off.`);
    if (!on && rows.get(id).busy) throw new KelvyronError('CONFLICT', `Agent ${id} is working on a task (${rows.get(id).status}); it can be turned off once the task is finished.`);
    outAgents[id] = on;
  }
  return { type: 'PROJECT_SETTINGS', values: outValues, agents: outAgents };
}

/** Applies a normalized change. Returns what each setting was before, for the audit record. */
export function applyProjectChange(rt, change, actor) {
  rt.orchestrator.requireProject();
  const before = {};
  const root = rt.root; const env = rt.env;
  // Mode last among the settings: setMode rewrites the file from its current content.
  const entries = Object.entries(change.values).sort(([a], [b]) => (a === 'mode') - (b === 'mode'));
  for (const [path, v] of entries) {
    const spec = specOf(path);
    before[path] = shown(spec, get(rt.config, path)) ?? null;
    if (path === 'mode') rt.orchestrator.setMode(v, actor);
    else setProjectConfig(root, path, checkProjectSetting(spec, v), { env });
  }
  const agents = {};
  for (const [id, on] of Object.entries(change.agents)) {
    const cur = rt.agents.agentState(id)?.status ?? 'CREATED';
    agents[id] = { before: cur };
    if (on && !ON.has(cur)) rt.agents.activate(id, actor);
    else if (!on && ON.has(cur)) {
      // COMPLETED goes back to AVAILABLE first (the lifecycle has no COMPLETED -> DISABLED step).
      if (cur === 'COMPLETED') rt.agents.transition(id, 'AVAILABLE', 'idle');
      rt.agents.deactivate(id, actor);
    }
    else if (!on && cur === 'CREATED') { rt.agents.transition(id, 'REGISTERED', 'registered'); rt.agents.deactivate(id, actor); }
    agents[id].after = rt.agents.agentState(id)?.status ?? cur;
  }
  return { before, agents };
}
