// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Provider configuration from the web UI: the read model of providers with their key
// state (never a key), and the closed list of non-secret settings the UI may change. Settings are
// written to the human-owned global config (<KELVYRON_HOME>/config.json, never the project file);
// keys go to the provider secret store (runtime/security/provider-secrets.mjs).
//
// Security-relevant settings (sandbox, approver mode, bwrapPath, trusted channels, any command,
// apiKeyEnv, remote base URLs) are not in the list and cannot be changed from the UI.
import { COMPLEXITIES, COST_POLICIES, EFFORT_LEVELS, MODEL_NAME, ROLES, ROLE_MODELS } from '../adapters/tuning.mjs';

const ROLE_HELP = Object.freeze({ plan: 'plan and task list', review: 'reviews and the critic of a run', code: 'code changes', write: 'research and documents', brainstorm: 'analyses' });
import { join } from 'node:path';
import { chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { globalHome } from '../core/paths.mjs';
import { readJson, atomicWriteJson, withLock, ensureDir } from '../core/util/fs.mjs';
import { assertValid } from '../core/util/schema.mjs';
import { loadSchema } from '../core/util/schemas.mjs';
import { CONFIG_VERSION, LEGACY_CONFIG_VERSIONS } from '../core/config/config.mjs';
import { KelvyronError } from '../core/util/errors.mjs';
import { answered } from '../core/execution/provider-check.mjs';
import { SECRET_SLOTS, describeSecrets, checkSecretValue, last4Of, credentialVariable } from '../security/provider-secrets.mjs';

const MODEL = MODEL_NAME;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
export const SETTINGS_LIMITS = Object.freeze({ maxChangesPerRequest: 12, maxBudgetUsd: 100_000, maxMissionBudgetUsd: 1_000, warnRatio: 0.8 });

const aiIds = (rt) => [...rt.aiProviders.keys()].filter((id) => id !== 'scripted');
const agentIds = (rt) => [...rt.agentProviders.keys()].filter((id) => ID.test(id));
const tuningSupport = (rt, id) => { try { return rt.agentProviders.get(id)?.tuningSupport?.() ?? null; } catch { return null; } };
const reportsCost = (rt, id) => { try { return Boolean(rt.agentProviders.get(id)?.capabilities?.().costReporting?.supported); } catch { return false; } };

/** The settings the UI may change, with their validation. Built from the providers present. */
export function settingSpecs(rt) {
  const specs = [
    { path: 'providers.ai.order', label: 'AI provider order', kind: 'order', options: aiIds(rt) },
    { path: 'providers.agents.order', label: 'Agent provider order', kind: 'order', options: agentIds(rt) },
    { path: 'providers.agents.default', label: 'Default agent provider', kind: 'choice', options: agentIds(rt), nullable: true },
    { path: 'resources.maxConcurrency', label: 'Maximum concurrent tasks', kind: 'int', min: 1, max: 16 },
    { path: 'resources.maxAgentSessions', label: 'Maximum concurrent agent sessions', kind: 'int', min: 1, max: 5 },
    { path: 'resources.budgetUsd', label: 'Project budget (USD, estimated cost)', kind: 'usd', min: 0, max: SETTINGS_LIMITS.maxBudgetUsd, nullable: true },
    { path: 'providers.ai.ollama.baseUrl', label: 'Ollama host', kind: 'loopbackUrl', nullable: true },
    // Analysis and planning tasks as read-only agent missions (approval still required).
    { path: 'providers.ai.useAgentsForAnalysis', label: 'Use agent providers for analysis and planning tasks', kind: 'choice', options: ['auto', 'always', 'never'] },
    // Cost: model choice of AI calls, and effort by task complexity (runtime/adapters/tuning.mjs).
    { path: 'providers.ai.costPolicy', label: 'AI model choice (cost policy)', kind: 'choice', options: [...COST_POLICIES] },
  ];
  for (const id of aiIds(rt)) {
    if (!EFFORT_LEVELS[id]) continue;
    for (const c of COMPLEXITIES) specs.push({ path: `providers.ai.${id}.efforts.${c}`, label: `${id} effort for ${c} complexity tasks`, kind: 'choice', options: [...EFFORT_LEVELS[id]], nullable: true });
  }
  for (const id of agentIds(rt)) {
    specs.push({ path: `providers.agents.${id}.model`, label: `${id} model`, kind: 'model', nullable: true });
    const tuning = tuningSupport(rt, id);
    if (tuning?.models) for (const c of COMPLEXITIES) specs.push({ path: `providers.agents.${id}.models.${c}`, label: `${id} model for ${c} complexity tasks`, kind: 'model', nullable: true });
    // A model per role (runtime/adapters/tuning.mjs): empty keeps the built-in model of the role, if any.
    if (tuning?.models) for (const r of ROLES) specs.push({ path: `providers.agents.${id}.roles.${r}`, label: `${id} model for the ${r} role (${ROLE_HELP[r]})`, kind: 'model', nullable: true, builtin: ROLE_MODELS[id]?.[r] ?? null });
    if (tuning?.efforts) for (const c of COMPLEXITIES) specs.push({ path: `providers.agents.${id}.efforts.${c}`, label: `${id} effort for ${c} complexity tasks`, kind: 'choice', options: [...tuning.efforts], nullable: true });
    if (reportsCost(rt, id)) specs.push({ path: `providers.agents.${id}.maxBudgetUsd`, label: `${id} per-mission budget (USD, reported by the CLI)`, kind: 'usd', min: 0.01, max: SETTINGS_LIMITS.maxMissionBudgetUsd, nullable: true });
  }
  return specs;
}

const get = (obj, path) => path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
function set(obj, path, value) {
  const keys = path.split('.'); let o = obj;
  for (const k of keys.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object' || Array.isArray(o[k])) o[k] = {}; o = o[k]; }
  if (value === undefined) delete o[keys.at(-1)]; else o[keys.at(-1)] = value;
}

function checkUrl(v) {
  let u; try { u = new URL(v); } catch { throw new KelvyronError('VALIDATION', 'The Ollama host must be a URL such as http://127.0.0.1:11434.'); }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash || v.length > 200) {
    throw new KelvyronError('VALIDATION', 'The Ollama host must be https, or http to a loopback address, without credentials, query or fragment.');
  }
  return `${u.origin}${u.pathname}`.replace(/\/$/, '');
}

/** Validates one value against its spec. Returns the value to store (undefined = back to the default). */
export function checkSetting(spec, value) {
  const bad = (m) => { throw new KelvyronError('VALIDATION', `${spec.label}: ${m}`); };
  if (value === null) {
    if (!spec.nullable) bad('a value is required.');
    // null means "no default agent" / "no budget"; for a model or the host it restores the default.
    return spec.kind === 'model' || spec.kind === 'loopbackUrl' ? undefined : null;
  }
  switch (spec.kind) {
    case 'order': {
      if (!Array.isArray(value) || value.length < 1 || value.length > spec.options.length) bad(`a list of 1 to ${spec.options.length} provider ids.`);
      if (new Set(value).size !== value.length || value.some((v) => !spec.options.includes(v))) bad(`unknown or repeated provider id (allowed: ${spec.options.join(', ')}).`);
      return [...value];
    }
    case 'choice': if (!spec.options.includes(value)) bad(`must be one of ${spec.options.join(', ')}.`); return value;
    case 'int': if (!Number.isInteger(value) || value < spec.min || value > spec.max) bad(`an integer from ${spec.min} to ${spec.max}.`); return value;
    case 'usd': if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max) bad(`a number from ${spec.min} to ${spec.max}.`); return Math.round(value * 100) / 100;
    case 'model': if (typeof value !== 'string' || !MODEL.test(value)) bad('a letter or digit, then letters, digits and . _ : / @ [ ] - only, at most 100 characters.'); return value;
    case 'loopbackUrl': if (typeof value !== 'string') bad('must be text.'); return checkUrl(value);
    default: return bad('not editable.');
  }
}

/** Normalizes a SETTINGS change: { values: { path: value } } with known paths only. */
export function normalizeSettings(rt, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new KelvyronError('VALIDATION', 'values must be an object of setting paths.');
  const entries = Object.entries(values);
  if (!entries.length || entries.length > SETTINGS_LIMITS.maxChangesPerRequest) throw new KelvyronError('VALIDATION', `1 to ${SETTINGS_LIMITS.maxChangesPerRequest} settings per change.`);
  const specs = new Map(settingSpecs(rt).map((s) => [s.path, s]));
  const out = {};
  for (const [path, value] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const spec = specs.get(path);
    if (!spec) throw new KelvyronError('VALIDATION', 'A setting is not editable from the web UI (security settings, commands and remote endpoints are changed in the global config by hand).');
    const v = checkSetting(spec, value);
    out[path] = v === undefined ? null : v;
  }
  return out;
}

/**
 * Normalizes a requested change into what the step-up binding shows. A key is represented by its
 * SHA-256, length and (20 characters or more) last 4 characters, computed by the browser and checked
 * again against the value when the change is confirmed.
 */
export function normalizeChange(rt, change) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw new KelvyronError('VALIDATION', 'change must be an object.');
  const type = change.type;
  if (type === 'SET_KEY' || type === 'REMOVE_KEY') {
    const provider = String(change.provider ?? '');
    if (!Object.hasOwn(SECRET_SLOTS, provider)) throw new KelvyronError('VALIDATION', `provider must be one of ${Object.keys(SECRET_SLOTS).join(', ')}.`);
    const variable = credentialVariable(rt.config, provider);
    if (type === 'REMOVE_KEY') return { type, provider, variable };
    const sha = String(change.valueSha256 ?? '');
    if (!SHA256_HEX.test(sha)) throw new KelvyronError('VALIDATION', 'valueSha256 must be the hex SHA-256 of the key.');
    const length = change.length;
    if (!Number.isInteger(length) || length < 8 || length > 512) throw new KelvyronError('VALIDATION', 'length must be the key length (8 to 512).');
    const last4 = change.last4 ?? null;
    if (length >= 20 ? !(typeof last4 === 'string' && /^[A-Za-z0-9._~+/=:-]{4}$/.test(last4)) : last4 !== null) throw new KelvyronError('VALIDATION', 'last4 must be the last 4 characters of a key of 20 characters or more, else null.');
    return { type, provider, variable, valueSha256: sha, length, last4 };
  }
  if (type === 'SETTINGS') return { type, values: normalizeSettings(rt, change.values) };
  throw new KelvyronError('VALIDATION', 'change.type must be SET_KEY, REMOVE_KEY or SETTINGS.');
}

/** Checks the key sent at confirmation against what was confirmed. Never echoes the value. */
export function keyMatches(change, value) {
  const v = checkSecretValue(value);
  const sha = createHash('sha256').update(v, 'utf8').digest('hex');
  return sha === change.valueSha256 && v.length === change.length && last4Of(v) === change.last4 ? v : null;
}

const globalConfigFile = (env) => join(globalHome(env), 'config.json');

/** Writes validated settings to the global config, under a lock, after a schema check of the result. */
export function applySettings(rt, values) {
  const env = rt.env;
  const file = globalConfigFile(env);
  ensureDir(globalHome(env));
  return withLock(join(globalHome(env), '.config.lock'), () => {
    const raw = readJson(file, {});
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new KelvyronError('INTEGRITY', 'the global config is not a JSON object; fix it by hand');
    const next = JSON.parse(JSON.stringify(raw));
    // The global config is human-owned and written here only on a confirmed change: the former
    // name of the format is updated at the same time.
    if (!next.configVersion || LEGACY_CONFIG_VERSIONS.includes(next.configVersion)) next.configVersion = CONFIG_VERSION;
    const effective = JSON.parse(JSON.stringify(rt.config));
    const before = {};
    for (const [path, v] of Object.entries(values)) {
      before[path] = get(rt.config, path) ?? null;
      const stored = v === null && (path.endsWith('.model') || path.endsWith('.baseUrl')) ? undefined : v;
      set(next, path, stored);
      if (stored !== undefined) set(effective, path, stored);
    }
    assertValid(loadSchema('config'), effective, 'configuration');
    atomicWriteJson(file, next, 0o600);
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
    return { before };
  }, { timeoutMs: 5000 });
}

function providerRows(rt, secrets) {
  const persisted = Object.fromEntries(rt.state.list('providers').map((p) => [p.id, p]));
  const slot = (id) => secrets.find((s) => s.provider === id) ?? null;
  const lastCheck = (h) => (h?.at ? String(h.at) : null);
  const rows = [];
  for (const id of aiIds(rt)) {
    const p = rt.aiProviders.get(id);
    const h = persisted[id]?.health;
    const key = slot(id);
    const configured = (() => { try { return p.isConfigured(); } catch { return false; } })();
    rows.push({
      id, kind: 'ai', detected: p.remote ? configured : h ? answered(h.status) : null,
      authenticated: !p.remote ? null : h ? answered(h.status) : null,
      method: !p.remote ? 'local (no key)' : key?.source === 'environment' ? `API key (environment variable ${key.variable})` : key?.source === 'store' ? 'API key (stored from the web UI)' : 'none',
      lastCheckAt: lastCheck(h), key,
    });
  }
  for (const id of agentIds(rt)) {
    const h = persisted[id]?.health;
    rows.push({
      id, kind: 'agent', detected: h ? h.status !== 'UNAVAILABLE' : null,
      authenticated: h ? (h.status === 'AVAILABLE' ? true : h.status === 'NOT_AUTHENTICATED' ? false : null) : null,
      method: 'CLI login, managed by the agent CLI itself (not from the web UI)', lastCheckAt: lastCheck(h), key: null,
    });
  }
  const brave = slot('brave');
  rows.push({ id: 'brave', kind: 'research', detected: brave ? brave.source !== 'none' : null, authenticated: null,
    method: brave?.source === 'environment' ? `API key (environment variable ${brave.variable})` : brave?.source === 'store' ? 'API key (stored from the web UI)' : 'none', lastCheckAt: null, key: brave });
  return rows;
}

/** GET /providers/settings: providers, key state (never a key), editable settings and their values. */
export function providerSettingsView(rt, { writable }) {
  const { slots, error, warning, storage } = describeSecrets(rt.env, rt.config, { remote: rt.approvals?.remote ?? null });
  const specs = settingSpecs(rt);
  return {
    providers: providerRows(rt, slots),
    settings: specs.map((s) => ({ ...s, value: get(rt.config, s.path) ?? null })),
    writable: writable.ok, notWritableReason: writable.ok ? null : writable.reason,
    storeError: error, storeWarning: warning ?? null,
    keyStorage: storage === 'daemon'
      ? 'Stored keys are held by the approval daemon (separate system user) and fetched for each provider call; the daemon records every release. Never written to your disk.'
      : 'Stored keys are encrypted (AES-256-GCM) in KELVYRON_HOME/secrets with a key kept in your desktop keyring. This protects copies of the file (backups, disk access, other accounts), not a program running as you while you are logged in.',
    note: 'Keys are write-only: only whether one is set, at most its last 4 characters and when it changed are ever shown. An environment variable takes precedence over a stored key. Agent CLIs (Claude Code, Codex) keep their own login. Security settings are not editable here.',
  };
}
