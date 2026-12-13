// Provider API keys entered from the web UI (cycle 2.15, docs/security.md "Provider keys from the
// web UI"). Before this, credentials came only from environment variables; that still works and
// takes precedence over a stored key.
//
// <BOOTSTRAP_HOME>/secrets/providers.json: directory 0700 and file 0600 owned by the user, never a
// link, bounded read, changed under a cross-process lock, written atomically. Never in a project
// directory, never in a config file, never in git. Not encrypted: a key stored next to the file
// would protect nothing against the same user, and the file mode is what keeps other accounts out
// (same model as ~/.claude/.credentials.json or ~/.codex/auth.json). Sandboxed agents cannot see
// BOOTSTRAP_HOME.
//
// Secrets are write-only through every interface: describe() returns whether a key is set, at most
// its last 4 characters (only for keys of 20 characters or more) and when it was changed; the value
// itself is only ever read by providerEnv(), which adds it to the environment handed to the AI
// providers and to web research (not to agent CLIs, which keep their own login, and not to
// workspace commands).
import { mkdirSync, lstatSync, chmodSync, openSync, fstatSync, readSync, closeSync, constants as fsConstants } from 'node:fs';
import { join } from 'node:path';
import { globalHome } from '../core/paths.mjs';
import { atomicWriteJson, withLock } from '../core/util/fs.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

// Provider id -> default environment variable. The variable actually used is the provider's
// apiKeyEnv (defaults or global config only), as for keys from the environment.
export const SECRET_SLOTS = Object.freeze({ anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', brave: 'BRAVE_API_KEY' });
export const SECRET_LIMITS = Object.freeze({ minChars: 8, maxChars: 512, last4MinChars: 20, maxFileBytes: 64 * 1024 });
const VALUE = /^[A-Za-z0-9._~+/=:-]+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export const secretsDir = (env = process.env) => join(globalHome(env), 'secrets');
const fileOf = (env) => join(secretsDir(env), 'providers.json');
const lockOf = (env) => join(secretsDir(env), '.providers.lock');
const empty = () => ({ version: 1, secrets: {} });

function ensureDir(env) {
  const dir = secretsDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new BootstrapError('INTEGRITY', 'the provider secret directory is not a plain directory; refused');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new BootstrapError('INTEGRITY', 'the provider secret directory is owned by another user; refused');
  if (st.mode & 0o077) chmodSync(dir, 0o700);
}

/** Reads the store. A link, a special file, another owner or group/other permissions are refused. */
export function readSecretStore(env = process.env) {
  let fd;
  try { fd = openSync(fileOf(env), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW); } catch (e) {
    if (e.code === 'ENOENT') return empty();
    throw new BootstrapError('INTEGRITY', 'the provider secret store is not a readable regular file; refused');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > SECRET_LIMITS.maxFileBytes) throw new BootstrapError('INTEGRITY', 'the provider secret store is not a regular file of the expected size; refused');
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new BootstrapError('INTEGRITY', 'the provider secret store is owned by another user; refused');
    if (st.mode & 0o077) throw new BootstrapError('INTEGRITY', 'the provider secret store is readable by other users (mode is not 0600); refused');
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < st.size) { const r = readSync(fd, buf, n, st.size - n, null); if (r === 0) break; n += r; }
    let j; try { j = JSON.parse(buf.subarray(0, n).toString('utf8')); } catch { throw new BootstrapError('INTEGRITY', 'the provider secret store is not valid JSON; refused'); }
    if (!j || j.version !== 1 || !j.secrets || typeof j.secrets !== 'object' || Array.isArray(j.secrets)) throw new BootstrapError('INTEGRITY', 'the provider secret store has an unknown format; refused');
    const secrets = {};
    for (const [id, v] of Object.entries(j.secrets)) {
      if (Object.hasOwn(SECRET_SLOTS, id) && v && typeof v.value === 'string' && VALUE.test(v.value)) secrets[id] = { value: v.value, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : null };
    }
    return { version: 1, secrets };
  } finally { closeSync(fd); }
}

function mutate(env, fn) {
  ensureDir(env);
  return withLock(lockOf(env), () => {
    const s = readSecretStore(env);
    const out = fn(s);
    atomicWriteJson(fileOf(env), s, 0o600);
    chmodSync(fileOf(env), 0o600);
    return out;
  }, { timeoutMs: 5000 });
}

/** Validates a key typed by a person. Error messages never contain the value. */
export function checkSecretValue(value) {
  if (typeof value !== 'string') throw new BootstrapError('VALIDATION', 'The key must be text.');
  const v = value.trim();
  if (v.length < SECRET_LIMITS.minChars || v.length > SECRET_LIMITS.maxChars) throw new BootstrapError('VALIDATION', `The key must be ${SECRET_LIMITS.minChars} to ${SECRET_LIMITS.maxChars} characters.`);
  if (!VALUE.test(v)) throw new BootstrapError('VALIDATION', 'The key may only contain letters, digits and . _ ~ + / = : - (no spaces or other characters).');
  return v;
}
export const last4Of = (v) => (typeof v === 'string' && v.length >= SECRET_LIMITS.last4MinChars ? v.slice(-4) : null);
const slot = (id) => { if (!Object.hasOwn(SECRET_SLOTS, id)) throw new BootstrapError('VALIDATION', 'This provider has no API key managed by Bootstrap.'); return id; };

export function setProviderSecret(env, id, value, { now = new Date().toISOString() } = {}) {
  slot(id);
  const v = checkSecretValue(value);
  return mutate(env, (s) => { const replaced = Boolean(s.secrets[id]); s.secrets[id] = { value: v, updatedAt: now }; return { replaced, last4: last4Of(v), updatedAt: now }; });
}
export function removeProviderSecret(env, id) {
  slot(id);
  return mutate(env, (s) => { const existed = Boolean(s.secrets[id]); delete s.secrets[id]; return { existed }; });
}

/** Environment variable a provider reads its key from (validated like the providers do). */
export function credentialVariable(config, id) {
  const name = id === 'brave' ? config?.research?.braveApiKeyEnv : config?.providers?.ai?.[id]?.apiKeyEnv;
  return typeof name === 'string' && ENV_NAME.test(name) ? name : SECRET_SLOTS[id];
}

/** Public, value-free description of each slot. */
export function describeSecrets(env, config) {
  let store = empty(); let error = null;
  try { store = readSecretStore(env); } catch (e) { error = e.message; }
  const out = Object.keys(SECRET_SLOTS).map((id) => {
    const variable = credentialVariable(config, id);
    const stored = store.secrets[id];
    const fromEnv = typeof env[variable] === 'string' && env[variable].length > 0;
    return {
      provider: id, variable, stored: Boolean(stored), last4: stored ? last4Of(stored.value) : null, updatedAt: stored?.updatedAt ?? null,
      environmentSet: fromEnv, source: fromEnv ? 'environment' : stored ? 'store' : 'none',
    };
  });
  return { slots: out, error };
}

/**
 * The environment handed to AI providers and web research: the host environment plus stored keys
 * for variables the environment does not already set (an explicit environment variable wins).
 * Returns { env, warning }; an unreadable store never stops the runtime.
 */
export function providerEnv(env, config) {
  let store;
  try { store = readSecretStore(env); } catch (e) { return { env, warning: `provider keys stored from the web UI are ignored: ${e.message}` }; }
  const ids = Object.keys(store.secrets);
  if (!ids.length) return { env, warning: null };
  const out = { ...env };
  for (const id of ids) {
    const name = credentialVariable(config, id);
    if (!(typeof out[name] === 'string' && out[name].length)) out[name] = store.secrets[id].value;
  }
  return { env: out, warning: null };
}
