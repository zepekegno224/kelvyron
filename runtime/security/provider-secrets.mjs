// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Provider API keys entered from the web UI (cycle 2.15, docs/security.md "Provider keys and
// settings from the web UI"). Credentials from environment variables still work and take precedence
// over a stored key.
//
// Where a stored key lives (cycle 2.16):
//   daemon mode     in the approval daemon's home (separate system user, 0600); this process asks
//                   the daemon for a key only when a provider call needs it (secret-release, audited
//                   and rate limited by the daemon). Nothing is written to the user's disk.
//   in-process mode <KELVYRON_HOME>/secrets/providers.json (directory 0700, file 0600, owner
//                   checked, never a link, bounded read, cross-process lock, atomic write). Each key
//                   is encrypted with AES-256-GCM under a random 256-bit wrapping key kept in the
//                   desktop keyring (libsecret, through `secret-tool`). Without a usable keyring a
//                   key is stored in clear text in the same 0600 file, with an explicit warning, and
//                   migrated to the encrypted form as soon as the keyring works.
//
// What encryption at rest protects: copies of the file (backups, a disk read without the session,
// another local account). It does not protect against a program running as the same user while the
// session is open: it can ask the keyring for the wrapping key, or read this process's memory.
//
// Secrets are write-only through every interface: describe() returns whether a key is set, at most
// its last 4 characters (only for keys of 20 characters or more) and when it was changed. The value
// is only read by a SecretSource (createSecretSource), which hands it to the AI providers and web
// research at call time (not to agent CLIs, which keep their own login, and not to workspace
// commands). Sandboxed agents cannot see KELVYRON_HOME and never get a source.
import { mkdirSync, lstatSync, chmodSync, openSync, fstatSync, readSync, closeSync, statSync, constants as fsConstants } from 'node:fs';
import { join, delimiter, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson, withLock } from '../core/util/fs.mjs';
import { KelvyronError } from '../core/util/errors.mjs';
import { envValue } from '../core/util/env.mjs';

// Provider id -> default environment variable. The variable actually used is the provider's
// apiKeyEnv (defaults or global config only), as for keys from the environment.
export const SECRET_SLOTS = Object.freeze({ anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', xai: 'XAI_API_KEY', brave: 'BRAVE_API_KEY' });
export const SECRET_LIMITS = Object.freeze({ minChars: 8, maxChars: 512, last4MinChars: 20, maxFileBytes: 64 * 1024 });
const VALUE = /^[A-Za-z0-9._~+/=:-]+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX16 = /^[0-9a-f]{16}$/;

export const secretsDir = (env = process.env) => join(globalHome(env), 'secrets');
const fileOf = (env) => join(secretsDir(env), 'providers.json');
const lockOf = (env) => join(secretsDir(env), '.providers.lock');
const empty = () => ({ version: 2, secrets: {} });
const sha256hex = (s) => createHash('sha256').update(s).digest('hex');

function ensureDir(env) {
  const dir = secretsDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new KelvyronError('INTEGRITY', 'the provider secret directory is not a plain directory; refused');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new KelvyronError('INTEGRITY', 'the provider secret directory is owned by another user; refused');
  if (st.mode & 0o077) chmodSync(dir, 0o700);
}

// ------------------------------------------------------------------ desktop keyring (secret-tool)

const KEYRING_TIMEOUT_MS = 5000;
const UNAVAILABLE_TTL_MS = 60_000;
const wrapCache = new Map(); // home id -> { key, keyId } (process memory only)
const unavailable = new Map(); // home id -> { at, reason }
const homeId = (env) => sha256hex(`bootstrap-home\u0000${globalHome(env)}`).slice(0, 16);
// Keyring entry of the wrapping key. "bootstrap-orchestrator" is the former service name: an entry
// found only under it is copied under the current name the first time it is read (the old entry is
// kept, never deleted), so keys stored before the rename stay readable.
const KEYRING_SERVICE = 'kelvyron';
const LEGACY_KEYRING_SERVICE = 'bootstrap-orchestrator';
const attrs = (env, service = KEYRING_SERVICE) => ['service', service, 'purpose', 'provider-key-wrap', 'home', homeId(env)];
const keyIdOf = (key) => sha256hex(Buffer.concat([Buffer.from('bootstrap-wrap-id\u0000'), key])).slice(0, 16);

/**
 * The secret-tool binary: KELVYRON_SECRET_TOOL or BOOTSTRAP_SECRET_TOOL (absolute path, or "off" to never use a keyring),
 * else `secret-tool` found on this environment's PATH. Only the given environment is searched (an
 * environment without PATH has no keyring).
 */
export function keyringTool(env = process.env) {
  const forced = envValue(env, 'SECRET_TOOL');
  if (forced === 'off') return null;
  if (typeof forced === 'string' && forced) return isAbsolute(forced) ? forced : null;
  for (const dir of String(env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, 'secret-tool');
    try { const st = statSync(p); if (st.isFile() && (st.mode & 0o111)) return p; } catch { /* next */ }
  }
  return null;
}
// secret-tool needs the session bus variables; provider keys and other secrets are not passed to it.
const CREDENTIAL_NAME = /(api[_-]?key|access[_-]?key|private[_-]?key|token|passw|credential|_secret$|^secret)/i;
const toolEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k, v]) => typeof v === 'string' && !CREDENTIAL_NAME.test(k)));
function runTool(env, args, input) {
  const tool = keyringTool(env);
  if (!tool) return { error: envValue(env, 'SECRET_TOOL') === 'off' ? 'the keyring is turned off (KELVYRON_SECRET_TOOL=off)' : 'secret-tool (libsecret) is not installed' };
  const viaNode = /\.(mjs|js)$/.test(tool);
  const r = spawnSync(viaNode ? process.execPath : tool, viaNode ? [tool, ...args] : args, { input: input ?? '', encoding: 'utf8', timeout: KEYRING_TIMEOUT_MS, env: toolEnv(env), maxBuffer: 64 * 1024 });
  if (r.error) return { error: `secret-tool could not run (${r.error.code ?? r.error.message})` };
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '').trim() };
}

/** Looks up the wrapping key. { key, keyId } | { missing: true } | { error }. Never creates one. */
function lookupWrapKey(env) {
  const id = homeId(env);
  if (wrapCache.has(id)) return wrapCache.get(id);
  const u = unavailable.get(id);
  if (u && Date.now() - u.at < UNAVAILABLE_TTL_MS) return { error: u.reason };
  const fail = (reason) => { unavailable.set(id, { at: Date.now(), reason }); return { error: reason }; };
  const read = (service) => {
    const r = runTool(env, ['lookup', ...attrs(env, service)]);
    if (r.error) return fail(r.error);
    const out = r.stdout.trim();
    if (r.status === 0 && B64.test(out) && Buffer.from(out, 'base64').length === 32) return { key: Buffer.from(out, 'base64') };
    if (r.status === 0 && out) return fail('the keyring entry for provider keys is malformed');
    if (r.status === 1 && !out && !r.stderr) return { missing: true }; // reachable keyring, no entry under this name
    return fail(`the desktop keyring is not reachable (${r.stderr.slice(0, 160) || `exit ${r.status}`})`);
  };
  let found = read(KEYRING_SERVICE);
  if (found.missing) {
    const legacy = read(LEGACY_KEYRING_SERVICE);
    if (legacy.key) {
      // Copied under the current name; when the copy fails the key is still used from the old entry.
      runTool(env, ['store', '--label', 'KELVYRON provider key encryption', ...attrs(env)], legacy.key.toString('base64'));
      found = legacy;
    } else if (legacy.error) return legacy;
  }
  if (!found.key) return found;
  const v = { key: found.key, keyId: keyIdOf(found.key) };
  wrapCache.set(id, v); unavailable.delete(id);
  return v;
}
function createWrapKey(env) {
  const key = randomBytes(32);
  const r = runTool(env, ['store', '--label', 'KELVYRON provider key encryption', ...attrs(env)], key.toString('base64'));
  if (r.error || r.status !== 0) { const reason = r.error ?? `secret-tool store failed (${r.stderr.slice(0, 160) || `exit ${r.status}`})`; unavailable.set(homeId(env), { at: Date.now(), reason }); return { error: reason }; }
  wrapCache.delete(homeId(env));
  const back = lookupWrapKey(env); // read back what the keyring holds
  if (!back.key || !back.key.equals(key)) return { error: 'the keyring did not keep the provider key encryption key' };
  return back;
}
/** Clears the in-memory keyring cache (tests, and after a failed decryption). */
export function forgetKeyringCache() { wrapCache.clear(); unavailable.clear(); }
/** { available, reason } without creating anything. */
export function keyringStatus(env = process.env) {
  const r = lookupWrapKey(env);
  return r.error ? { available: false, reason: r.error } : { available: true, reason: null };
}

const aad = (id, keyId) => Buffer.from(`bootstrap-provider-secret\u0000v2\u0000${id}\u0000${keyId}`);
function encrypt(wrap, id, value) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', wrap.key, iv);
  c.setAAD(aad(id, wrap.keyId));
  const ct = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return { protection: 'keyring', keyId: wrap.keyId, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
function decrypt(wrap, id, e) {
  if (e.keyId !== wrap.keyId) throw new KelvyronError('INTEGRITY', 'this provider key was encrypted with another keyring key (the keyring entry was replaced or belongs to another session); enter the key again');
  try {
    const d = createDecipheriv('aes-256-gcm', wrap.key, Buffer.from(e.iv, 'base64'));
    d.setAAD(aad(id, e.keyId)); d.setAuthTag(Buffer.from(e.tag, 'base64'));
    const v = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
    if (!VALUE.test(v)) throw new Error('bad value');
    return v;
  } catch { throw new KelvyronError('INTEGRITY', 'a stored provider key fails its authentication check (file edited or damaged); enter the key again'); }
}

// ------------------------------------------------------------------ file

/**
 * Reads the store without decrypting anything. Version 1 (cycle 2.15, clear text) is read as clear
 * entries. A link, a special file, another owner or group/other permissions are refused.
 */
export function readRawStore(env = process.env) {
  let fd;
  try { fd = openSync(fileOf(env), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW); } catch (e) {
    if (e.code === 'ENOENT') return empty();
    throw new KelvyronError('INTEGRITY', 'the provider secret store is not a readable regular file; refused');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > SECRET_LIMITS.maxFileBytes) throw new KelvyronError('INTEGRITY', 'the provider secret store is not a regular file of the expected size; refused');
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new KelvyronError('INTEGRITY', 'the provider secret store is owned by another user; refused');
    if (st.mode & 0o077) throw new KelvyronError('INTEGRITY', 'the provider secret store is readable by other users (mode is not 0600); refused');
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < st.size) { const r = readSync(fd, buf, n, st.size - n, null); if (r === 0) break; n += r; }
    let j; try { j = JSON.parse(buf.subarray(0, n).toString('utf8')); } catch { throw new KelvyronError('INTEGRITY', 'the provider secret store is not valid JSON; refused'); }
    if (!j || ![1, 2].includes(j.version) || !j.secrets || typeof j.secrets !== 'object' || Array.isArray(j.secrets)) throw new KelvyronError('INTEGRITY', 'the provider secret store has an unknown format; refused');
    const secrets = {};
    for (const [id, v] of Object.entries(j.secrets)) {
      if (!Object.hasOwn(SECRET_SLOTS, id) || !v || typeof v !== 'object') continue;
      const updatedAt = typeof v.updatedAt === 'string' ? v.updatedAt : null;
      if ((j.version === 1 || v.protection === 'plain') && typeof v.value === 'string' && VALUE.test(v.value)) secrets[id] = { protection: 'plain', value: v.value, updatedAt };
      else if (j.version === 2 && v.protection === 'keyring' && HEX16.test(String(v.keyId)) && [v.iv, v.tag, v.ct].every((x) => typeof x === 'string' && B64.test(x) && x.length <= 2048)) {
        secrets[id] = { protection: 'keyring', keyId: v.keyId, iv: v.iv, tag: v.tag, ct: v.ct, updatedAt, last4: typeof v.last4 === 'string' && /^[A-Za-z0-9._~+/=:-]{4}$/.test(v.last4) ? v.last4 : null };
      }
    }
    return { version: 2, secrets };
  } finally { closeSync(fd); }
}

/**
 * Decrypted view of the store: { version: 1, secrets: { id: { value, updatedAt, protection } } }.
 * An entry that cannot be decrypted has value null and an error.
 */
export function readSecretStore(env = process.env) {
  const raw = readRawStore(env);
  const secrets = {};
  for (const [id, e] of Object.entries(raw.secrets)) {
    if (e.protection === 'plain') { secrets[id] = { value: e.value, updatedAt: e.updatedAt, protection: 'file' }; continue; }
    const w = lookupWrapKey(env);
    try {
      if (!w.key) throw new KelvyronError('INTEGRITY', w.error ?? 'the keyring entry holding the provider key encryption key is missing; enter the keys again');
      secrets[id] = { value: decrypt(w, id, e), updatedAt: e.updatedAt, protection: 'keyring' };
    } catch (err) { secrets[id] = { value: null, updatedAt: e.updatedAt, protection: 'keyring', error: err.message }; }
  }
  return { version: 1, secrets };
}

function writeRaw(env, raw) {
  const out = { version: 2, secrets: {} };
  for (const [id, e] of Object.entries(raw.secrets)) {
    out.secrets[id] = e.protection === 'plain'
      ? { protection: 'plain', value: e.value, updatedAt: e.updatedAt }
      : { protection: 'keyring', keyId: e.keyId, iv: e.iv, tag: e.tag, ct: e.ct, updatedAt: e.updatedAt, last4: e.last4 ?? null };
  }
  atomicWriteJson(fileOf(env), out, 0o600);
  chmodSync(fileOf(env), 0o600);
}
function mutate(env, fn) {
  ensureDir(env);
  return withLock(lockOf(env), () => {
    const raw = readRawStore(env);
    const out = fn(raw);
    writeRaw(env, raw);
    return out;
  }, { timeoutMs: 5000 });
}

/**
 * The wrapping key for a write: the existing one, or a new one when the keyring is reachable and no
 * entry is encrypted yet. Never replaces a key that encrypted entries depend on.
 */
function wrapForWrite(env, raw) {
  const w = lookupWrapKey(env);
  if (w.key) return w;
  if (w.missing) {
    if (Object.values(raw.secrets).some((e) => e.protection === 'keyring')) return { error: 'the keyring entry holding the provider key encryption key is missing; the encrypted keys cannot be read (enter them again)' };
    return createWrapKey(env);
  }
  return w;
}
const PLAIN_WARNING = (reason) => `Provider keys are stored UNENCRYPTED in KELVYRON_HOME/secrets/providers.json (mode 0600) because the desktop keyring is not usable: ${reason}. They will be encrypted automatically once the keyring works.`;

/** Encrypts clear entries in place when the keyring is usable. Returns { migrated, warning }. */
function migrateIn(env, raw) {
  const plain = Object.entries(raw.secrets).filter(([, e]) => e.protection === 'plain');
  if (!plain.length) return { migrated: 0, warning: null };
  const w = wrapForWrite(env, raw);
  if (!w.key) return { migrated: 0, warning: PLAIN_WARNING(w.error) };
  for (const [id, e] of plain) raw.secrets[id] = { ...encrypt(w, id, e.value), updatedAt: e.updatedAt, last4: last4Of(e.value) };
  return { migrated: plain.length, warning: null };
}

/**
 * Encrypts every clear-text entry (from cycle 2.15 or a keyring outage) when the keyring is usable.
 * Cheap when there is nothing to migrate (one bounded file read). Returns { migrated, warning }.
 */
export function migrateProviderSecrets(env = process.env) {
  let raw;
  try { raw = readRawStore(env); } catch (e) { return { migrated: 0, warning: `provider keys stored from the web UI are ignored: ${e.message}` }; }
  if (!Object.values(raw.secrets).some((e) => e.protection === 'plain')) return { migrated: 0, warning: null };
  const w = lookupWrapKey(env);
  if (w.error) return { migrated: 0, warning: PLAIN_WARNING(w.error) };
  try { return mutate(env, (r) => migrateIn(env, r)); } catch (e) { return { migrated: 0, warning: `provider keys could not be encrypted: ${e.message}` }; }
}

/** Validates a key typed by a person. Error messages never contain the value. */
export function checkSecretValue(value) {
  if (typeof value !== 'string') throw new KelvyronError('VALIDATION', 'The key must be text.');
  const v = value.trim();
  if (v.length < SECRET_LIMITS.minChars || v.length > SECRET_LIMITS.maxChars) throw new KelvyronError('VALIDATION', `The key must be ${SECRET_LIMITS.minChars} to ${SECRET_LIMITS.maxChars} characters.`);
  if (!VALUE.test(v)) throw new KelvyronError('VALIDATION', 'The key may only contain letters, digits and . _ ~ + / = : - (no spaces or other characters).');
  return v;
}
export const last4Of = (v) => (typeof v === 'string' && v.length >= SECRET_LIMITS.last4MinChars ? v.slice(-4) : null);
const slot = (id) => { if (!Object.hasOwn(SECRET_SLOTS, id)) throw new KelvyronError('VALIDATION', 'This provider has no API key managed by KELVYRON.'); return id; };

/** In-process store. Returns { replaced, last4, updatedAt, protection: 'keyring' | 'file', warning }. */
export function setProviderSecret(env, id, value, { now = new Date().toISOString() } = {}) {
  slot(id);
  const v = checkSecretValue(value);
  return mutate(env, (raw) => {
    const replaced = Boolean(raw.secrets[id]);
    const w = wrapForWrite(env, raw);
    if (w.key) {
      raw.secrets[id] = { ...encrypt(w, id, v), updatedAt: now, last4: last4Of(v) };
      migrateIn(env, raw);
      return { replaced, last4: last4Of(v), updatedAt: now, protection: 'keyring', warning: null };
    }
    raw.secrets[id] = { protection: 'plain', value: v, updatedAt: now };
    return { replaced, last4: last4Of(v), updatedAt: now, protection: 'file', warning: PLAIN_WARNING(w.error) };
  });
}
export function removeProviderSecret(env, id) {
  slot(id);
  return mutate(env, (raw) => { const existed = Boolean(raw.secrets[id]); delete raw.secrets[id]; return { existed }; });
}

/** Environment variable a provider reads its key from (validated like the providers do). */
export function credentialVariable(config, id) {
  const name = id === 'brave' ? config?.research?.braveApiKeyEnv : config?.providers?.ai?.[id]?.apiKeyEnv;
  return typeof name === 'string' && ENV_NAME.test(name) ? name : SECRET_SLOTS[id];
}

/**
 * Public, value-free description of each slot. remote: the RemoteApprover in daemon mode (keys are
 * described by the daemon, the local file is not read).
 */
export function describeSecrets(env, config, { remote = null } = {}) {
  let stored = {}; let error = null; let warning = null;
  if (remote) {
    try { stored = remote.secretDescribe(); } catch (e) { error = e.message; }
    if (localSecretCount(env)) warning = LOCAL_SECRETS_IGNORED;
  } else {
    try {
      const raw = readRawStore(env);
      for (const [id, e] of Object.entries(raw.secrets)) stored[id] = { updatedAt: e.updatedAt, last4: e.protection === 'plain' ? last4Of(e.value) : e.last4 ?? null, protection: e.protection === 'plain' ? 'file' : 'keyring' };
      if (Object.values(raw.secrets).some((e) => e.protection === 'plain')) warning = PLAIN_WARNING(keyringStatus(env).reason ?? 'not migrated yet');
    } catch (e) { error = e.message; }
  }
  const out = Object.keys(SECRET_SLOTS).map((id) => {
    const variable = credentialVariable(config, id);
    const s = stored[id];
    const fromEnv = typeof env[variable] === 'string' && env[variable].length > 0;
    return {
      provider: id, variable, stored: Boolean(s), last4: s ? s.last4 ?? null : null, updatedAt: s?.updatedAt ?? null,
      environmentSet: fromEnv, source: fromEnv ? 'environment' : s ? 'store' : 'none', protection: s ? (remote ? 'daemon' : s.protection) : null,
    };
  });
  return { slots: out, error, warning, storage: remote ? 'daemon' : 'local' };
}
export const LOCAL_SECRETS_IGNORED = 'Daemon mode: provider keys in KELVYRON_HOME/secrets/providers.json are ignored (keys are held by the approval daemon). Enter them again in the web UI, then delete that file.';
/** Number of entries in the local store (0 when missing or unreadable). */
export const localSecretCount = (env) => { try { return Object.keys(readRawStore(env).secrets).length; } catch { return 0; } };

// ------------------------------------------------------------------ secret source (lazy, per runtime)

const RELEASE_CACHE_MS = 60_000;

/**
 * What AI providers and web research use to obtain a stored key at call time. One per runtime.
 *   has(id)            whether a stored key exists (no value is read; daemon: one describe call)
 *   value(id, purpose) the key (in-process: decrypted; daemon: released by the daemon, audited by it)
 *   knownValues()      keys this source handed out, for prompt redaction
 * Errors are thrown as KelvyronError; callers turn them into a provider error.
 */
export function createSecretSource({ env = process.env, remote = null, clock = () => Date.now() } = {}) {
  const released = new Map(); // id -> { value, at }
  let described = null; let raw = null;
  const local = () => { if (!raw) raw = readRawStore(env); return raw; };
  return {
    mode: remote ? 'daemon' : 'local',
    has(id) {
      if (!Object.hasOwn(SECRET_SLOTS, id)) return false;
      try {
        if (remote) { if (!described) described = remote.secretDescribe(); return Boolean(described[id]); }
        return Boolean(local().secrets[id]);
      } catch { return false; }
    },
    value(id, purpose = 'provider-call') {
      slot(id);
      const c = released.get(id);
      if (c && clock() - c.at < RELEASE_CACHE_MS) return c.value;
      let v;
      if (remote) v = remote.secretRelease(id, purpose);
      else {
        const e = local().secrets[id];
        if (!e) return undefined;
        if (e.protection === 'plain') v = e.value;
        else {
          const w = lookupWrapKey(env);
          if (!w.key) throw new KelvyronError('INTEGRITY', `the stored ${id} key cannot be decrypted: ${w.error ?? 'the keyring entry holding the encryption key is missing'}`);
          v = decrypt(w, id, e);
        }
      }
      if (typeof v !== 'string' || !VALUE.test(v)) throw new KelvyronError('INTEGRITY', `the stored ${id} key is unusable`);
      released.set(id, { value: v, at: clock() });
      return v;
    },
    knownValues() { return [...released.values()].map((x) => x.value); },
  };
}
