// bootstrap-approverd: the approval daemon for the separate approver identity (opt-in).
//
// It runs as a dedicated system user (bootstrap-approver) and is the only holder of:
//   <home>/keys/approver-ed25519.pem   Ed25519 private key that signs grants and use receipts (0600)
//   <home>/keys/passphrase.json        scrypt hash of the human approver passphrase (0600)
//   <home>/state/ledger.json           every grant it issued, its uses and revocations (0600)
// <home> itself must be 0700 and owned by the daemon user; the daemon refuses to start otherwise.
// The public key (<home>/keys/approver.pub) is not secret; the install script copies it to a
// root-owned place where the runtime pins it.
//
// Access control. Node exposes no SO_PEERCRED, so the daemon cannot read the uid of a peer. Who may
// connect is decided by the kernel through file permissions: the socket lives in a directory owned
// by the daemon user and the group bootstrap-approval (0750), and the socket itself is 0660. Only
// members of that group (the human's account) can connect. The daemon then trusts nothing a client
// says: every grant needs the approver passphrase, which it verifies itself and throttles, and every
// use of a grant is counted in its own ledger. Uid claims a client sends are logged, never trusted.
import { createServer } from 'node:net';
import { generateKeyPairSync, createPrivateKey, createPublicKey, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, existsSync, lstatSync, chmodSync, readFileSync, writeFileSync, linkSync, unlinkSync, rmSync, openSync, fstatSync, closeSync, constants as fsConstants } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, assertSocketPath } from '../core/util/fs.mjs';
import { checkFields } from './approval-engine.mjs';
import { PROTOCOL, MAX_LINE, GRANT_KIND, USE_KIND, signToken, verifyToken, keyId, bindingOf } from './approver-protocol.mjs';

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_PASSPHRASE = 12;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_EXPIRY_MIN = 7 * 24 * 60;
const uid = typeof process.getuid === 'function' ? process.getuid() : null;

const files = (home) => ({
  keys: join(home, 'keys'), state: join(home, 'state'),
  priv: join(home, 'keys', 'approver-ed25519.pem'), pub: join(home, 'keys', 'approver.pub'),
  pass: join(home, 'keys', 'passphrase.json'), ledger: join(home, 'state', 'ledger.json'),
});

// A private file of this user: regular, single link, no group or other access, never a link.
function readPrivate(file, maxBytes = 1024 * 1024) {
  let fd;
  try { fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`${file} cannot be opened safely (${e.code})`); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (uid !== null && st.uid !== uid) || (st.mode & 0o077) || st.size > maxBytes) throw new Error(`${file} is not a private regular file of the daemon user (mode 0600, single link)`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function assertPrivateDir(dir) {
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (uid !== null && st.uid !== uid) throw new Error(`${dir} is not owned by the daemon user (uid ${uid})`);
  if (st.mode & 0o077) throw new Error(`${dir} must be mode 0700 (it is ${(st.mode & 0o777).toString(8)})`);
}

// Creates the daemon home layout and the key pair if missing. Idempotent; never replaces a key.
export function initApproverHome(home) {
  const f = files(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const d of [home, f.keys, f.state]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); assertPrivateDir(d); }
  if (!existsSync(f.priv)) {
    if (existsSync(f.ledger)) throw new Error(`the signing key ${f.priv} is missing while a ledger exists; restore the key or move the ledger aside explicitly`);
    const { privateKey } = generateKeyPairSync('ed25519');
    const tmp = `${f.priv}.${process.pid}.${randomBytes(6).toString('hex')}.new`;
    writeFileSync(tmp, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    try { linkSync(tmp, f.priv); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
  }
  const priv = createPrivateKey(readPrivate(f.priv, 4096));
  const pem = createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  writeFileSync(f.pub, pem, { mode: 0o644 }); chmodSync(f.pub, 0o644);
  return { publicKeyPem: pem, publicKeyFile: f.pub };
}

const hashPass = (pass, salt) => scryptSync(String(pass).normalize('NFKC'), Buffer.from(salt, 'hex'), 32, SCRYPT);

export function setDaemonPassphrase(home, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new Error(`the approver passphrase needs at least ${MIN_PASSPHRASE} characters`);
  assertPrivateDir(files(home).keys);
  const salt = randomBytes(16).toString('hex');
  atomicWriteJson(files(home).pass, { version: 1, salt, hash: hashPass(passphrase, salt).toString('hex'), createdAt: new Date().toISOString(), failures: [] }, 0o600);
}

export async function startApproverDaemon({ home, socket, socketMode = 0o660, clock = () => Date.now(), log = () => {} }) {
  const f = files(home);
  for (const d of [home, f.keys, f.state]) assertPrivateDir(d);
  const privPem = readPrivate(f.priv, 4096);
  if (!privPem) throw new Error(`no signing key in ${f.keys}; run "bootstrap-approverd init" first`);
  const privateKey = createPrivateKey(privPem);
  const publicKey = createPublicKey(privateKey);
  const kid = keyId(publicKey);
  const loadLedger = () => { const t = readPrivate(f.ledger); return t ? JSON.parse(t) : { version: 1, grants: {} }; };
  let ledger = loadLedger();
  const saveLedger = () => atomicWriteJson(f.ledger, ledger, 0o600);

  function checkPassphrase(pass) {
    const t = readPrivate(f.pass, 64 * 1024);
    const rec = t ? JSON.parse(t) : null;
    if (!rec?.hash) return { ok: false, error: 'no approver passphrase is configured in the daemon' };
    const now = clock();
    const recent = (rec.failures ?? []).filter((x) => now - x < WINDOW_MS);
    if (recent.length >= MAX_FAILURES) return { ok: false, error: 'too many wrong approver passphrases; locked for 15 minutes' };
    const good = typeof pass === 'string' && pass.length <= 1024 && timingSafeEqual(hashPass(pass, rec.salt), Buffer.from(rec.hash, 'hex'));
    atomicWriteJson(f.pass, { ...rec, failures: good ? [] : [...recent, now] }, 0o600);
    return good ? { ok: true } : { ok: false, error: 'wrong approver passphrase; nothing was changed' };
  }

  function prune() {
    const now = clock();
    for (const [n, g] of Object.entries(ledger.grants)) if (Date.parse(g.expiresAt) + MAX_EXPIRY_MIN * 60000 < now) delete ledger.grants[n];
  }

  const ops = {
    hello: () => ({ ok: true, protocol: PROTOCOL, keyId: kid, uid }),
    pubkey: () => ({ ok: true, keyId: kid, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }),
    authenticate: (m) => { const c = checkPassphrase(m.passphrase); return c.ok ? { ok: true } : c; },
    grant: (m) => {
      const a = m.approval;
      if (!a || typeof a !== 'object') return { ok: false, error: 'invalid request: approval missing' };
      const b = bindingOf(a);
      if (!/^apr[-_][A-Za-z0-9_-]{1,80}$/.test(b.approvalId)) return { ok: false, error: 'invalid request: approval id' };
      try { checkFields({ action: b.action, target: b.target, environment: b.environment, scope: b.scope }); } catch (e) { return { ok: false, error: `invalid request: ${e.message}` }; }
      const exp = Number(m.expiresInMinutes ?? 60); const maxUses = Number(m.maxUses ?? 1);
      if (!(Number.isInteger(exp) && exp >= 1 && exp <= MAX_EXPIRY_MIN)) return { ok: false, error: `invalid request: expiration must be 1 to ${MAX_EXPIRY_MIN} minutes` };
      if (!(Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= 100)) return { ok: false, error: 'invalid request: maxUses must be 1 to 100' };
      const name = String(m.approver ?? '');
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) return { ok: false, error: 'invalid request: approver name' };
      const c = checkPassphrase(m.passphrase);
      if (!c.ok) return c;
      prune();
      if (Object.values(ledger.grants).some((g) => g.approvalId === b.approvalId)) return { ok: false, error: `approval ${b.approvalId} was already granted by this daemon; a new request is needed` };
      const now = clock();
      const payload = { v: 1, kind: GRANT_KIND, keyId: kid, ...b, approver: { name, channel: 'approverd', kind: 'human' }, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + exp * 60000).toISOString(), maxUses, nonce: randomBytes(16).toString('hex') };
      ledger.grants[payload.nonce] = { approvalId: b.approvalId, expiresAt: payload.expiresAt, maxUses, uses: 0, revoked: false };
      saveLedger();
      log(`grant ${b.approvalId} ${b.action} by ${name}`);
      return { ok: true, grant: signToken(privateKey, payload) };
    },
    consume: (m) => {
      const g = verifyToken(publicKey, m.grant, GRANT_KIND);
      if (!g) return { ok: false, error: 'grant signature invalid' };
      if (typeof m.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(m.challenge)) return { ok: false, error: 'invalid request: challenge' };
      const entry = ledger.grants[g.nonce];
      if (!entry || entry.approvalId !== g.approvalId) return { ok: false, error: 'grant unknown to this daemon' };
      if (entry.revoked) return { ok: false, error: 'grant revoked' };
      if (Date.parse(entry.expiresAt) <= clock()) return { ok: false, error: 'grant expired' };
      if (entry.uses >= entry.maxUses) return { ok: false, error: 'grant already fully used (replay refused)' };
      entry.uses += 1; saveLedger();
      log(`use ${g.approvalId} ${entry.uses}/${entry.maxUses}`);
      return { ok: true, receipt: signToken(privateKey, { v: 1, kind: USE_KIND, keyId: kid, approvalId: g.approvalId, grantNonce: g.nonce, use: entry.uses, maxUses: entry.maxUses, challenge: m.challenge, at: new Date(clock()).toISOString() }) };
    },
    revoke: (m) => {
      const id = String(m.approvalId ?? '');
      const c = checkPassphrase(m.passphrase);
      if (!c.ok) return c;
      let n = 0;
      for (const g of Object.values(ledger.grants)) if (g.approvalId === id && !g.revoked) { g.revoked = true; n += 1; }
      saveLedger();
      return { ok: true, revoked: n };
    },
  };

  const handle = (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, error: 'invalid request' };
    if (msg.protocol !== PROTOCOL) return { ok: false, error: `unsupported protocol (expected ${PROTOCOL})` };
    const op = ops[typeof msg.op === 'string' && Object.hasOwn(ops, msg.op) ? msg.op : ''];
    if (!op) return { ok: false, error: `unknown operation ${String(msg.op).slice(0, 40)}` };
    return op(msg);
  };

  const server = createServer((conn) => {
    let buf = ''; let answered = false;
    const reply = (res) => { if (!answered) { answered = true; conn.end(`${JSON.stringify(res)}\n`); } };
    conn.setTimeout(10000, () => conn.destroy());
    conn.on('data', (d) => {
      if (answered) return;
      buf += d.toString('utf8');
      if (buf.length > MAX_LINE) { reply({ ok: false, error: 'request too large' }); return; }
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let msg; try { msg = JSON.parse(buf.slice(0, i)); } catch { reply({ ok: false, error: 'invalid json' }); return; }
      let res; try { res = handle(msg); } catch (e) { res = { ok: false, error: 'daemon error' }; log(`error ${String(e.message).slice(0, 200)}`); }
      reply(res);
    });
    conn.on('error', () => {});
  });

  assertSocketPath(socket);
  try { if (lstatSync(socket).isSocket()) unlinkSync(socket); } catch { /* none */ }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, () => {
      chmodSync(socket, socketMode);
      resolve({
        socket, keyId: kid, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
        close: () => new Promise((r) => server.close(() => { try { rmSync(socket, { force: true }); } catch { /* gone */ } r(); })),
      });
    });
  });
}

