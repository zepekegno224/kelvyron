// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Versioned, layered configuration. Precedence (lowest to highest):
//   defaults < global (~/.bootstrap/config.json) < project (.bootstrap/config.json) < runtime overrides.
// Exception: the "security" section is taken from defaults + global only. A project file cannot
// weaken security; its security keys are ignored and reported as warnings, except protectedBranches,
// which project config may only extend.
import { join, dirname } from 'node:path';
import { existsSync, readFileSync, openSync, fstatSync, closeSync, constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import { readJson, atomicWrite, atomicWriteJson, ensureDir } from '../util/fs.mjs';
import { assertValid } from '../util/schema.mjs';
import { KelvyronError } from '../util/errors.mjs';
import { globalHome, projectPaths } from '../paths.mjs';
import { loadSchema } from '../util/schemas.mjs';

// Configuration format version. "2.1" is the former name of the same format (internal versions
// before the first public release): files that carry it are read exactly as "1" and are never
// rewritten for it, since a rewrite would change the digest of a trusted project file.
export const CONFIG_VERSION = '1';
export const LEGACY_CONFIG_VERSIONS = Object.freeze(['2.1']);
/** True for the current format under its current or former name. */
export const isCurrentConfigVersion = (v) => v === CONFIG_VERSION || LEGACY_CONFIG_VERSIONS.includes(v);
export const MODES = ['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'];

export const DEFAULTS = Object.freeze({
  configVersion: CONFIG_VERSION,
  mode: 'GENERIC_MODE',
  interaction: 'CLI_FIRST',
  providers: {
    ai: {
      order: ['anthropic', 'openai', 'gemini', 'xai', 'ollama'],
      // Who executes analysis and planning tasks when no AI provider has an API key.
      // auto: an authenticated agent provider (read-only mission) before a local model; always: an
      // agent provider only; never: the AI provider layer only. docs/provider-reference.md.
      useAgentsForAnalysis: 'auto',
      // Model choice of AI calls among the configured models: cheapest, balanced or best
      // (runtime/adapters/tuning.mjs, docs/provider-reference.md).
      costPolicy: 'balanced',
      anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', baseUrl: 'https://api.anthropic.com' },
      openai: { apiKeyEnv: 'OPENAI_API_KEY', baseUrl: 'https://api.openai.com' },
      gemini: { apiKeyEnv: 'GEMINI_API_KEY', baseUrl: 'https://generativelanguage.googleapis.com' },
      xai: { apiKeyEnv: 'XAI_API_KEY', baseUrl: 'https://api.x.ai' },
      ollama: { baseUrl: 'http://127.0.0.1:11434' },
    },
    agents: { order: ['claude-code', 'codex'], default: null, assignments: {}, fallback: {}, 'claude-code': { command: 'claude', permissionMode: 'acceptEdits' }, codex: { command: 'codex', sandbox: 'workspace-write' } },
  },
  resources: { maxConcurrency: 5, maxAgentSessions: 2, taskTimeoutMs: 600000, maxRetries: 2, contextBudgetChars: 48000, budgetUsd: null },
  security: { preAuthorized: [], protectedBranches: ['main', 'master', 'production', 'release/*'], trustedApprovalChannels: ['cli-tty'], allowPrivateResearchHosts: false, allowAgentPermissionBypass: false, agentSandbox: 'required' },
  research: { searchProvider: 'none', searxngUrl: null, braveApiKeyEnv: 'BRAVE_API_KEY', timeoutMs: 15000, maxFetchPerTask: 3, excerptPassages: 3, excerptChars: 1200 },
  // auto: existing JSON state keeps file storage; a project without state gets sqlite (pinned at init).
  storage: { backend: 'auto' },
  companyOs: { enabled: false, domains: [] },
  // Project language ("en" or "fr"): AI calls and agent missions write in it, and deliverable
  // exports use its labels. null: not set (no language rule; exports in English).
  language: null,
  // Publication export of deliverables (company/deliverables/export.mjs, docs/startup-mode.md).
  // requireApproval: only an APPROVED version is exported, unless --draft (not settable from an
  // untrusted project file).
  deliverables: { export: { organization: null, logo: null, accentColor: '#1F3A8A', language: null, evidence: 'annex', requireApproval: true } },
  qualityGates: { requireAcceptanceCriteria: true },
  // Autopilot (docs/autopilot.md): new workflow runs advance by themselves while "kelvyron serve"
  // (or "kelvyron autopilot watch") runs; each run stops at gates, reviews and failures, and is
  // paused when its spend reaches budgetUsd (reported or estimated cost of its calls). Not settable
  // from an untrusted project file (not in UNTRUSTED_ALLOW).
  // retry: passing provider errors (rate limit, timeout, unavailable) of tasks that change nothing
  // are retried by the supervisor after baseDelayMs, doubled each time (docs/autopilot.md).
  autopilot: { enabledByDefault: true, budgetUsd: 5, intervalMs: 5000, maxIdleChains: 3, idleBackoffMs: 30000, maxParallelRuns: 2,
    retry: { enabled: true, maxAuto: 2, baseDelayMs: 60000, maxDelayMs: 900000 }, stallGraceMs: 300000, staleApprovalHours: 24 },
});

const clone = (v) => JSON.parse(JSON.stringify(v));
function deepMerge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base?.[k] ?? {}, v) : v;
  return out;
}

// Project config integrity. The workspace config.json is writable by agents, yet some of its keys
// name commands that KELVYRON later runs OUTSIDE the agent sandbox (quality gates, agent CLI
// commands). The human-trusted digest of the file is stored in the protected project directory;
// when the file no longer matches it, those executable keys are not applied.
// An unreadable file has a digest that never matches a trust record (audit A42-04: no crash).
export const fileDigest = (f) => { const r = readRegularFile(f); if (r.missing) return null; if (r.unreadable) return 'unreadable'; return createHash('sha256').update(r.buf).digest('hex'); };
// Shared bounded reader for workspace-controlled files (audits A44-01, A45-02).
export { readRegularFile, MAX_CONFIG_BYTES } from '../util/fs.mjs';
import { readRegularFile } from '../util/fs.mjs';
function trustRecordDigest(pp) {
  // Invalid, non-regular (FIFO, A44-03) or oversized record: untrusted (A43-04).
  const r = readRegularFile(pp.configIntegrity, { maxBytes: 64 * 1024 });
  if (!r.buf) return null;
  try { return JSON.parse(r.buf.toString('utf8'))?.digest ?? null; } catch { return null; }
}
export function readProjectConfigOnce(root, env = process.env) {
  const pp = projectPaths(root, env);
  const r = readRegularFile(pp.config);
  if (r.missing) return { cfg: null, trusted: true, missing: true };
  if (r.unreadable) return { cfg: null, trusted: false, unreadable: true, notRegular: Boolean(r.notRegular) };
  let cfg = null;
  try { cfg = JSON.parse(r.buf.toString('utf8')); } catch { cfg = null; }
  const digest = createHash('sha256').update(r.buf).digest('hex');
  const trusted = pp.layout === 'protected' && trustRecordDigest(pp) === digest;
  return { cfg, trusted, digest };
}
// Writes the project config and trusts exactly the bytes written (audit A42-02). The digest is
// computed from the buffer, never re-read from disk: if anything replaces the file after the
// write, it no longer matches and is untrusted.
export function writeTrustedProjectConfig(root, env, data) {
  const pp = projectPaths(root, env);
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const digest = createHash('sha256').update(text).digest('hex');
  atomicWrite(pp.config, text);
  if (pp.layout !== 'protected') return null;
  ensureDir(dirname(pp.configIntegrity));
  atomicWriteJson(pp.configIntegrity, { digest, trustedAt: new Date().toISOString() }, 0o600);
  return digest;
}
// expectedDigest binds the trust decision to the exact bytes the human reviewed (audit C41-02):
// if the file changed after it was shown, nothing is trusted.
export function trustProjectConfig(root, env = process.env, expectedDigest = undefined) {
  const pp = projectPaths(root, env);
  if (pp.layout !== 'protected') return null;
  const digest = fileDigest(pp.config);
  if (expectedDigest !== undefined && digest !== expectedDigest) throw new KelvyronError('CONFLICT', 'The project config changed after it was shown for review; nothing was trusted. Run the command again.');
  ensureDir(dirname(pp.configIntegrity));
  atomicWriteJson(pp.configIntegrity, { digest, trustedAt: new Date().toISOString() }, 0o600);
  return digest;
}
export function isProjectConfigTrusted(root, env = process.env) {
  const pp = projectPaths(root, env);
  const once = readProjectConfigOnce(root, env);
  if (once.missing) return true;
  // A workspace-layout file has no trust record: it is never trusted (only its allowlist is read).
  if (pp.layout !== 'protected') return false;
  return once.trusted;
}
// Keys that choose a network destination or the host variable a credential is read from (audit
// N-01). They are honored only from the defaults and the human-owned global config, never from the
// project file, even when the human trusted it: the workspace is writable by agents.
const DESTINATION_KEYS = { ai: ['baseUrl', 'apiKeyEnv', 'baseUrlLocked'], research: ['searchProvider', 'searxngUrl', 'braveApiKeyEnv'] };
function stripDestinations(cfg) {
  const removed = [];
  for (const [id, p] of Object.entries(cfg.providers?.ai ?? {})) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    for (const k of DESTINATION_KEYS.ai) if (p[k] !== undefined) { removed.push(`providers.ai.${id}.${k}`); delete p[k]; }
  }
  for (const k of DESTINATION_KEYS.research) if (cfg.research?.[k] !== undefined) { removed.push(`research.${k}`); delete cfg.research[k]; }
  return removed;
}
// Trust levels (audit C41-01):
//   internal  DEFAULTS above, shipped with KELVYRON.
//   user      the global config in KELVYRON_HOME, written by the human owner.
//   trusted   a project file in the protected layout whose digest a human trusted ("config trust",
//             passphrase) or that "kelvyron init" itself created. Network destinations and
//             security settings are still taken from internal + user only.
//   untrusted every other project file: protected layout with a changed digest (ignored entirely,
//             except protectedBranches), and every workspace-layout (legacy) file, which has no trust
//             record and may come from a cloned repository. For the latter only the allowlist
//             below is kept; everything else (commands, arguments, environment, custom providers,
//             quality gates, permission modes, research, interaction...) is dropped.
// An allowlist, not a denylist: new executable settings are untrusted by default.
const UNTRUSTED_ALLOW = {
  configVersion: true, mode: true,
  storage: { backend: true },
  companyOs: { enabled: true, domains: true },
  language: true,
  deliverables: { export: { organization: true, logo: true, accentColor: true, language: true, evidence: true } },
  resources: { maxConcurrency: true, maxAgentSessions: true, taskTimeoutMs: true, maxRetries: true, contextBudgetChars: true },
  security: { protectedBranches: true },
  providers: { agents: { order: true, default: true, assignments: true, fallback: true } },
};
function pickAllowed(cfg, allow, path, dropped) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(cfg)) {
    const rule = allow[k];
    const here = path ? `${path}.${k}` : k;
    if (rule === true) out[k] = v;
    else if (rule && v && typeof v === 'object' && !Array.isArray(v)) { const sub = pickAllowed(v, rule, here, dropped); if (sub && Object.keys(sub).length) out[k] = sub; }
    else dropped.push(here);
  }
  return out;
}
// Provider selection keys may only name providers; values are strings or arrays of strings.
function selectionOnly(cfg, dropped) {
  const a = cfg.providers?.agents;
  if (!a) return;
  for (const k of ['assignments', 'fallback']) {
    const m = a[k];
    if (m === undefined) continue;
    if (!m || typeof m !== 'object' || Array.isArray(m) || !Object.values(m).every((v) => typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string')))) { delete a[k]; dropped.push(`providers.agents.${k}`); }
  }
  if (a.order !== undefined && !(Array.isArray(a.order) && a.order.every((x) => typeof x === 'string'))) { delete a.order; dropped.push('providers.agents.order'); }
  if (a.default !== undefined && a.default !== null && typeof a.default !== 'string') { delete a.default; dropped.push('providers.agents.default'); }
}
export function sanitizeUntrusted(cfg) {
  const dropped = [];
  const out = pickAllowed(cfg, UNTRUSTED_ALLOW, '', dropped) ?? {};
  selectionOnly(out, dropped);
  return { config: out, dropped };
}

export function loadConfig(root, { env = process.env, overrides = {}, ignoreProject = false, priorWarnings = null } = {}) {
  const schema = loadSchema('config');
  const globalFile = join(globalHome(env), 'config.json');
  const pp = projectPaths(root, env);
  const projectFile = pp.config;
  const globalCfg = readJson(globalFile, {});
  const warnings = [...(priorWarnings ?? [])];
  let projectCfg = {};
  // One read: content and trust come from the same bytes (A43-01).
  const once = ignoreProject ? { missing: true, trusted: true } : readProjectConfigOnce(root, env);
  if (!ignoreProject && !once.missing) {
    if (once.unreadable) warnings.push(once.notRegular ? 'project config is not a regular file: it is ignored' : 'project config is unreadable: it is ignored');
    else if (once.cfg === null) warnings.push('project config is not valid JSON: it is ignored');
    projectCfg = once.cfg ?? {};
    if (!projectCfg || typeof projectCfg !== 'object' || Array.isArray(projectCfg)) { warnings.push('project config is not a JSON object: it is ignored'); projectCfg = {}; }
  }
  if (pp.layout === 'protected' && !once.missing) {
    if (!once.trusted) {
      // Fail closed (audit N-01): an untrusted project file has no effect at all until the human
      // reviews it and runs "kelvyron config trust" (refused inside agent sessions).
      if (Object.keys(projectCfg).length) warnings.push('project config changed since a human last trusted it: the whole file is ignored. Review the project config.json (.kelvyron/ or .bootstrap/), then run "kelvyron config trust".');
      // Only settings that can solely add protection survive: protected branches.
      const pb = projectCfg.security?.protectedBranches;
      if (projectCfg.configVersion && !isCurrentConfigVersion(projectCfg.configVersion)) warnings.push(`project config version ${projectCfg.configVersion} differs from ${CONFIG_VERSION}; it is not applied until migrated ("kelvyron update")`);
      projectCfg = Array.isArray(pb) ? { security: { protectedBranches: pb.filter((b) => typeof b === 'string') } } : {};
    }
  }
  const projectTrust = pp.layout === 'protected' && once.trusted ? 'trusted' : 'untrusted';
  // Workspace (legacy) layout: no trust record can exist, so only the allowlist applies (C2-01, C41-01).
  if (pp.layout !== 'protected') {
    const { config: kept, dropped } = sanitizeUntrusted(projectCfg);
    if (dropped.length) warnings.push(`untrusted project config (workspace layout): ${dropped.join(', ')} ignored. Only descriptive settings are read from it; set commands in the global config, or run "kelvyron security relocate" and "kelvyron config trust"`);
    projectCfg = kept;
  }
  const destinations = stripDestinations(projectCfg);
  if (destinations.length) warnings.push(`project config cannot choose network destinations or credential variables: ${destinations.join(', ')} ignored (set them in the global config)`);
  for (const [label, cfg] of [['global', globalCfg], ['project', projectCfg]]) {
    if (cfg.configVersion && !isCurrentConfigVersion(cfg.configVersion)) warnings.push(`${label} config version ${cfg.configVersion} differs from ${CONFIG_VERSION}; it is not applied until migrated ("kelvyron update")`);
  }
  // A project file from another version is not applied (its keys may have other meanings) until migrated.
  if (projectCfg.configVersion && !isCurrentConfigVersion(projectCfg.configVersion)) projectCfg = {};
  const { legacy: _legacy, ...projectWithoutLegacy } = projectCfg;
  projectCfg = projectWithoutLegacy;
  const { security: projSec, ...projRest } = projectCfg;
  let merged = deepMerge(deepMerge(clone(DEFAULTS), globalCfg), projRest);
  if (projSec) {
    const ignored = Object.keys(projSec).filter((k) => k !== 'protectedBranches');
    if (ignored.length) warnings.push(`project config cannot change protected security settings: ${ignored.join(', ')} ignored`);
    if (Array.isArray(projSec.protectedBranches)) {
      merged.security.protectedBranches = [...new Set([...merged.security.protectedBranches, ...projSec.protectedBranches])];
    }
  }
  merged = deepMerge(merged, overrides);
  merged.configVersion = CONFIG_VERSION;
  try { assertValid(schema, merged, 'configuration'); } catch (e) {
    // An invalid untrusted project file must not deny service to every command (C41-06): it is
    // dropped and reported. Invalid global or trusted settings still fail, as before.
    if (projectTrust !== 'untrusted' || !Object.keys(projectCfg).length) throw e;
    warnings.push(`untrusted project config is invalid and was ignored: ${e.message}`);
    return loadConfig(root, { env, overrides, ignoreProject: true, priorWarnings: warnings });
  }
  return { config: merged, sources: { globalFile, projectFile }, warnings, projectTrust };
}

export function getPath(obj, path) { return path.split('.').reduce((o, k) => o?.[k], obj); }

// Writes a single key into the project config file, after validating the resulting merged config.
export function setProjectConfig(root, path, value, { env } = {}) {
  if (path.startsWith('security.') && path !== 'security.protectedBranches') {
    throw new KelvyronError('UNAUTHORIZED', 'Security settings can only be changed in the global config by the human owner');
  }
  const parts = path.split('.');
  if ((parts[0] === 'providers' && parts[1] === 'ai' && DESTINATION_KEYS.ai.includes(parts[3])) || (parts[0] === 'research' && DESTINATION_KEYS.research.includes(parts[1]))) {
    throw new KelvyronError('UNAUTHORIZED', `${path} chooses a network destination or a credential variable: set it in the global config (${join(globalHome(env), 'config.json')}), not in the project`);
  }
  const file = projectPaths(root, env).config;
  // The digest is renewed only if the file was trusted before this change, so a "config set"
  // never launders edits made to the file by someone else.
  const once = readProjectConfigOnce(root, env);
  if (once.unreadable || (!once.missing && !once.cfg)) throw new KelvyronError('INTEGRITY', `${file} is unreadable or not valid JSON; fix it by hand`);
  const wasTrusted = once.trusted;
  const cfg = once.cfg ?? { configVersion: CONFIG_VERSION };
  const keys = path.split('.');
  let o = cfg;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = value;
  const { config } = loadConfig(root, { env, overrides: {} });
  assertValid(loadSchema('config'), deepMerge(config, cfg), 'configuration');
  if (wasTrusted) writeTrustedProjectConfig(root, env, cfg);
  else atomicWriteJson(file, cfg);
  return cfg;
}

// A412-05 (residual A45-06): "config trust" shows the raw file, but JSON.parse
// keeps the LAST value of a duplicated key, so a reviewer could read one qualityGates block while
// another one is what runs. effectiveExecutableSettings parses the bytes the way KELVYRON does and
// lists every executable setting that would apply (quality gate commands, and every command, args,
// env, shell or script value anywhere in the file), and the paths of duplicated keys.
const EXEC_KEYS = new Set(['command', 'commands', 'cmd', 'args', 'prefixArgs', 'versionArgs', 'env', 'shell', 'script', 'bin', 'executable', 'run']);
export function findDuplicateKeys(raw) {
  const dups = []; let i = 0; const s = String(raw);
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const str = () => { let j = i + 1; while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1; const t = s.slice(i, j + 1); i = j + 1; try { return JSON.parse(t); } catch { return t; } };
  const val = (path, depth) => {
    ws(); if (depth > 200) throw new Error('too deep');
    if (s[i] === '{') {
      i++; const seen = new Set();
      for (;;) { ws(); if (s[i] === '}') { i++; return; } if (s[i] !== '"') throw new Error('bad'); const k = str(); const p = path ? `${path}.${k}` : k; if (seen.has(k)) dups.push(p); seen.add(k); ws(); if (s[i] !== ':') throw new Error('bad'); i++; val(p, depth + 1); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === '}') { i++; return; } throw new Error('bad'); }
    }
    if (s[i] === '[') {
      i++; let n = 0;
      for (;;) { ws(); if (s[i] === ']') { i++; return; } val(`${path}[${n++}]`, depth + 1); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ']') { i++; return; } throw new Error('bad'); }
    }
    if (s[i] === '"') { str(); return; }
    const m = /^[^,\]}\s]+/.exec(s.slice(i)); if (!m) throw new Error('bad'); i += m[0].length;
  };
  try { val('', 0); } catch { /* invalid JSON: reported by the caller through JSON.parse */ }
  return dups;
}
export function effectiveExecutableSettings(raw) {
  let cfg;
  try { cfg = JSON.parse(String(raw).replace(/^﻿/, '')); } catch { return { valid: false, gates: [], settings: [], duplicates: [] }; }
  const gates = (Array.isArray(cfg?.qualityGates?.gates) ? cfg.qualityGates.gates : []).map((g, n) => ({ id: g?.id ?? `#${n}`, command: g?.command ?? null }));
  const settings = [];
  const walk = (o, path, depth) => {
    if (!o || typeof o !== 'object' || depth > 50) return;
    for (const [k, v] of Object.entries(o)) {
      const p = Array.isArray(o) ? `${path}[${k}]` : path ? `${path}.${k}` : k;
      if (!Array.isArray(o) && EXEC_KEYS.has(k)) settings.push({ path: p, value: v });
      else walk(v, p, depth + 1);
    }
  };
  walk(cfg, '', 0);
  return { valid: true, gates, settings, duplicates: findDuplicateKeys(raw) };
}
export function describeExecutableSettings(raw) {
  const e = effectiveExecutableSettings(raw);
  if (!e.valid) return 'Effective executable settings: none (the file is not valid JSON and would be ignored).';
  const lines = ['Effective executable settings after parsing (what would actually run; a duplicated key keeps its LAST value):'];
  if (e.gates.length) for (const g of e.gates) lines.push(`  quality gate ${JSON.stringify(g.id)} runs: ${g.command === null ? '(no command)' : JSON.stringify(g.command)}`);
  else lines.push('  quality gates: none');
  for (const s of e.settings) if (!/^qualityGates\.gates\[\d+\]\.command$/.test(s.path)) lines.push(`  ${s.path} = ${JSON.stringify(s.value)}`);
  if (e.duplicates.length) lines.push(`  WARNING duplicate keys (only the last one applies): ${e.duplicates.join(', ')}`);
  return lines.join('\n');
}
