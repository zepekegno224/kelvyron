// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Append-only, hash-chained audit log (JSONL).
//
// Integrity layers:
// - Every entry carries the hash of the previous entry and, when a key is available, an HMAC of its
//   own hash with the audit key (kept in the protected Bootstrap home, never visible to sandboxed
//   agents).
// - A signed state record (log identity, monotonic sequence number, entry count, last hash, byte
//   size, legacy-entry count, integrity incidents) binds the file. Its MAC also covers the project
//   identity, so a log and head taken from another project never verify (audit C41-03).
// - The authoritative copy of that state, the "anchor", lives OUTSIDE the audit directory, in
//   <BOOTSTRAP_HOME>/audit-anchors/<projectId>.json. head.json next to the log is a mirror. Restoring
//   an older head and the matching log prefix (rollback), or deleting the log and its head together,
//   no longer matches the anchor. A latched violation is stored in the anchor, so it survives any
//   restore of the audit directory.
// - Crash consistency (audit C41-05): before an append, the anchor records the intended next state
//   as "pending". After a crash the next writer completes the append (the entry is on disk and its
//   MAC is valid), drops it (nothing was written) or trims a torn partial line; anything else is a
//   violation. Each recovery is itself recorded.
// - A violation stays latched until a human runs "bootstrap audit acknowledge" (passphrase). The
//   acknowledgement keeps the incident in the signed state and in the log; it never claims that the
//   lost history was restored.
//
// Limits (see docs/security.md): the anchor is a file under the same OS user. It stops sandboxed
// agents and a rollback of the audit directory alone (for example a workspace-layout log), not an
// unconfined same-user process that rewrites the anchor too (residual C2-04). Without a key (inside
// the sandbox) none of the signed layers apply.
import { assertRegularIfPresent } from '../core/util/fs.mjs';
import { appendFileSync, readFileSync, existsSync, openSync, writeSync, fsyncSync, closeSync, ftruncateSync, renameSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { ensureDir, withLock, atomicWriteJson } from '../core/util/fs.mjs';
import { sha256, canonical, now, newId } from '../core/util/ids.mjs';
import { redact } from './secret-redaction.mjs';
import { BootstrapError } from '../core/util/errors.mjs';

const GENESIS = '0'.repeat(64);
const STATE_FIELDS = ['logId', 'seq', 'count', 'hash', 'size', 'legacy'];

export class AuditLog {
  // anchor: { dir, projectId }. Without it the head file is the only state record (tests, tools).
  constructor(file, key = null, { anchor = null } = {}) {
    this.file = file; this.lock = `${file}.lock`; this.key = key; this.headFile = join(dirname(file), 'head.json');
    this.projectId = anchor?.projectId ?? '';
    this.anchorFile = anchor && key ? join(anchor.dir, `${anchor.projectId}.json`) : null;
  }

  mac(text) { return this.key ? createHmac('sha256', this.key).update(text).digest('hex') : null; }
  macOk(text, mac) {
    const a = Buffer.from(this.mac(text) ?? '', 'hex'); const b = Buffer.from(String(mac ?? ''), 'hex');
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  }

  // ---- signed state records ----------------------------------------------------------------
  stateText(kind, s) {
    return `v2|${kind}|${this.projectId}|${canonical({ ...Object.fromEntries(STATE_FIELDS.map((k) => [k, s[k] ?? null])), broken: s.broken ?? null, incidents: s.incidents ?? [], pending: s.pending ?? null })}`;
  }
  readState(kind, file) {
    if (!existsSync(file)) return { missing: true };
    let s;
    try { s = JSON.parse(readFileSync(file, 'utf8')); } catch { return { invalid: true }; }
    if (s.v === 2) return this.macOk(this.stateText(kind, s), s.mac) ? s : { invalid: true };
    // Version 1 head (before C41-03): count:hash[:legacy[:broken]]. Read for migration only.
    if (kind === 'head' && s.v === undefined) {
      const text = s.legacy === undefined ? `${s.count}:${s.hash}` : s.broken === undefined ? `${s.count}:${s.hash}:${s.legacy}` : `${s.count}:${s.hash}:${s.legacy}:${s.broken}`;
      return this.macOk(text, s.mac) ? { ...s, v: 1 } : { invalid: true };
    }
    return { invalid: true };
  }
  writeState(kind, file, s) {
    const rec = { v: 2, ...Object.fromEntries(STATE_FIELDS.map((k) => [k, s[k] ?? null])), ...(s.broken ? { broken: s.broken } : {}), incidents: s.incidents ?? [], ...(s.pending ? { pending: s.pending } : {}) };
    rec.mac = this.mac(this.stateText(kind, rec));
    atomicWriteJson(file, rec, 0o600);
  }
  readHead() { const h = this.readState('head', this.headFile); return h.missing || h.invalid ? null : h; }

  // ---- file inspection ---------------------------------------------------------------------
  scan() {
    if (!assertRegularIfPresent(this.file)) return { count: 0, hash: GENESIS, size: 0, lines: [], torn: null };
    const buf = readFileSync(this.file);
    const text = buf.toString('utf8');
    const endsClean = text.length === 0 || text.endsWith('\n');
    const parts = text.split('\n');
    const tail = endsClean ? null : parts.pop();
    const lines = parts.filter(Boolean);
    let hash = GENESIS;
    try { if (lines.length) hash = JSON.parse(lines.at(-1)).hash; } catch { hash = null; }
    return { count: lines.length, hash, size: buf.length, lines, torn: tail ? { at: buf.length - Buffer.byteLength(tail) } : null };
  }
  legacyCount(lines) { return lines.filter((l) => { try { return JSON.parse(l).mac === undefined; } catch { return false; } }).length; }
  entryOk(line, hash) { try { const e = JSON.parse(line); return e.hash === hash && this.macOk(e.hash, e.mac); } catch { return false; } }
  same(a, b) { return a && b && a.logId === b.logId && a.seq === b.seq && a.count === b.count && a.hash === b.hash; }

  // The authoritative state: the anchor when configured, otherwise the head.
  authority() { return this.anchorFile ? this.readState('anchor', this.anchorFile) : this.readState('head', this.headFile); }

  // Read-only classification of the current state. Returns { state, problem, recovery }.
  assess(f = this.scan()) {
    if (!this.key) return { state: null, problem: null };
    let a = this.authority();
    let head = this.anchorFile ? this.readState('head', this.headFile) : a;
    // Without an anchor, a version 1 head is migrated like a missing anchor.
    if (!this.anchorFile && a.v === 1) { head = a; a = { missing: true }; }
    const signed = f.lines.some((l) => { try { return JSON.parse(l).mac !== undefined; } catch { return true; } });
    if (a.invalid) return { problem: this.anchorFile ? 'audit anchor record invalid' : 'head record invalid' };
    if (a.missing) {
      // First signed use, or migration from a version 1 head: adopt only when the head (if any)
      // still matches the file and carries no recorded violation.
      if (head.invalid) return { problem: 'head record invalid' };
      if (!head.missing && head.v === 2) return { problem: 'audit anchor missing while a version 2 head exists (rollback or deleted anchor)' };
      if (head.missing && signed) return { problem: 'head record missing (the log may have been truncated or replaced)' };
      if (!head.missing && head.v === 1) {
        if (head.broken !== undefined) return { problem: head.broken };
        if (head.count !== f.count || head.hash !== f.hash) return { problem: `log does not match its head record (head ${head.count} entries, file ${f.count})` };
      }
      return { state: null, problem: null, adopt: { legacy: head.v === 1 && head.legacy !== undefined ? head.legacy : this.legacyCount(f.lines) } };
    }
    if (a.broken) return { state: a, problem: a.broken, latched: true };
    if (this.anchorFile) {
      if (head.missing) {
        if (!a.pending) return { state: a, problem: 'head record missing (the log may have been truncated or replaced)' };
      } else if (head.invalid) return { state: a, problem: 'head record invalid' };
      else if (head.logId !== a.logId) return { state: a, problem: 'head belongs to another audit log (replaced log)' };
      else if (!this.same(head, a) && !(a.pending && this.same(head, a.pending))) return { state: a, problem: `head does not match the audit anchor (head seq ${head.seq}, anchor seq ${a.seq}): rollback or replay` };
    }
    if (a.pending) {
      const p = a.pending;
      if (f.count === a.count && f.hash === a.hash && !f.torn) return { state: a, recovery: 'drop-pending' };
      if (f.count === a.count && f.hash === a.hash && f.torn && f.torn.at === a.size) return { state: a, recovery: 'trim-torn' };
      if (f.count === p.count && f.hash === p.hash && !f.torn && this.entryOk(f.lines.at(-1), p.hash)) return { state: a, recovery: 'complete' };
      return { state: a, problem: `log matches neither the committed nor the pending audit state (file ${f.count} entries, anchor ${a.count})` };
    }
    if (f.torn) return { state: a, problem: 'torn last line outside any pending append' };
    if (f.count !== a.count || f.hash !== a.hash) return { state: a, problem: `log does not match its anchored state (anchored ${a.count} entries, file ${f.count}): truncated, extended or replaced` };
    return { state: a, problem: null };
  }

  anchorDir() { ensureDir(dirname(this.anchorFile)); try { chmodSync(dirname(this.anchorFile), 0o700); } catch { /* best effort (A42-10) */ } }

  // Head first, anchor last: a crash in between leaves the anchor pending on exactly the state the
  // head already shows, which recovery completes.
  persist(s) {
    this.writeState('head', this.headFile, { ...s, pending: undefined });
    this.crashHook?.('head-written');
    if (this.anchorFile) { this.anchorDir(); this.writeState('anchor', this.anchorFile, { ...s, pending: undefined }); }
  }

  // Appends under the lock; the caller holds it.
  appendLocked(type, data, actor, problemIn) {
    let f = this.scan();
    let { state, problem, recovery, adopt } = this.key ? this.assess(f) : {};
    if (problemIn && !problem) problem = problemIn;
    const recovered = [];
    if (recovery === 'trim-torn') {
      const fd = openSync(this.file, 'r+'); try { ftruncateSync(fd, state.size); fsyncSync(fd); } finally { closeSync(fd); }
      f = this.scan(); recovered.push('trimmed a torn partial entry left by an interrupted append');
    }
    if (recovery === 'complete') { state = { ...state, ...state.pending }; recovered.push('completed an interrupted append (entry on disk, MAC valid)'); }
    if (recovery === 'drop-pending') recovered.push('dropped an interrupted append that wrote nothing');
    if (recovery) { state = { ...state, pending: undefined }; this.persist(state); }
    if (this.key && !state) state = { logId: randomBytes(16).toString('hex'), seq: 0, count: f.count, hash: f.hash, size: f.size, legacy: adopt?.legacy ?? this.legacyCount(f.lines), incidents: [] };
    if (this.key && problem && !state.broken) state = { ...state, broken: problem };
    const write = (t, d, a) => {
      const cur = this.scan();
      const body = { id: newId('aud'), at: now(), type: t, actor: a, data: redact(d), prev: cur.hash ?? GENESIS };
      const hash = sha256(canonical(body));
      const line = `${JSON.stringify({ ...body, hash, ...(this.key ? { mac: this.mac(hash) } : {}) })}\n`;
      assertRegularIfPresent(this.file); // never append to a FIFO or link (A47-08)
      if (!this.key) { appendFileSync(this.file, line, { mode: 0o600 }); return { ...body, hash }; }
      const next = { ...state, seq: state.seq + 1, count: cur.count + 1, hash, size: cur.size + Buffer.byteLength(line) };
      // Intent first (crash consistency): the authority records the next state as pending.
      const pending = { logId: state.logId, seq: next.seq, count: next.count, hash, size: next.size };
      if (this.anchorFile) { this.anchorDir(); this.writeState('anchor', this.anchorFile, { ...state, pending }); }
      else this.writeState('head', this.headFile, { ...state, pending });
      this.crashHook?.('pending-written');
      const fd = openSync(this.file, 'a', 0o600);
      try { writeSync(fd, line); fsyncSync(fd); } finally { closeSync(fd); }
      this.crashHook?.('appended');
      this.persist(next); state = next;
      return { ...body, hash, mac: this.mac(hash) };
    };
    ensureDir(dirname(this.file));
    for (const r of recovered) write('audit.recovered', { action: r }, 'system');
    return write(type, data, actor);
  }

  record(type, data = {}, actor = 'system') {
    ensureDir(dirname(this.file));
    return withLock(this.lock, () => this.appendLocked(type, data, actor));
  }

  // Human-authorized acknowledgement of a recorded violation. The incident stays in the signed
  // state and is written to the log; the lost history is not claimed to be restored. When the
  // file itself no longer chains, it is moved aside (never deleted) and a new segment starts.
  acknowledge({ reason, actor }) {
    if (!this.key) throw new BootstrapError('INTEGRITY', 'No audit key: nothing to acknowledge');
    return withLock(this.lock, () => {
      const f = this.scan();
      const { state, problem: stateProblem } = this.assess(f);
      const chain = this.chainCheck(f.lines);
      const problem = stateProblem ?? (chain.ok ? null : `${chain.reason} at entry ${chain.brokenAt}`);
      if (!problem) return { acknowledged: false, detail: 'no integrity violation is recorded' };
      let archived = null;
      if (!chain.ok || f.torn) {
        archived = `${this.file}.incident-${Date.now()}`;
        renameSync(this.file, archived);
      }
      const g = this.scan();
      const base = state ?? { logId: randomBytes(16).toString('hex'), seq: 0, legacy: 0, incidents: [] };
      const incident = { at: now(), problem, reason: reason ?? null, actor, previous: { seq: base.seq ?? null, count: base.count ?? null, hash: base.hash ?? null }, fileAtAck: { count: f.count, hash: f.hash }, archived };
      const fresh = { logId: base.logId, seq: (base.seq ?? 0) + 1, count: g.count, hash: g.hash, size: g.size, legacy: archived ? 0 : (base.legacy ?? this.legacyCount(g.lines)), incidents: [...(base.incidents ?? []), incident] };
      this.persist(fresh);
      const entry = this.appendLocked('audit.integrity_acknowledged', incident, actor);
      return { acknowledged: true, incident, entry: entry.id };
    });
  }

  chainCheck(lines) {
    let prev = GENESIS; let seenSigned = false;
    for (let i = 0; i < lines.length; i++) {
      let e;
      try { e = JSON.parse(lines[i]); } catch { return { ok: false, brokenAt: i, reason: 'unparseable line' }; }
      const { hash, mac, ...body } = e;
      if (e.prev !== prev) return { ok: false, brokenAt: i, reason: 'chain broken' };
      if (sha256(canonical(body)) !== hash) return { ok: false, brokenAt: i, reason: 'hash mismatch' };
      if (mac !== undefined && this.key && !this.macOk(hash, mac)) return { ok: false, brokenAt: i, reason: 'MAC mismatch (entry not written with the audit key)' };
      if (mac === undefined && seenSigned && this.key) return { ok: false, brokenAt: i, reason: 'unauthenticated entry after authenticated ones' };
      if (mac !== undefined) seenSigned = true;
      prev = hash;
    }
    return { ok: true, unauthenticated: lines.filter((l) => JSON.parse(l).mac === undefined).length };
  }

  count() { return this.scan().count; }
  lastHash() { return this.scan().hash ?? GENESIS; }

  read({ type, limit } = {}) {
    if (!existsSync(this.file)) return [];
    let rows = this.scan().lines.map((l) => JSON.parse(l));
    if (type) rows = rows.filter((r) => r.type === type || r.type.startsWith(`${type}.`));
    return limit ? rows.slice(-limit) : rows;
  }

  verify() {
    const f = this.scan();
    const chain = this.chainCheck(f.lines);
    if (!chain.ok) return { valid: false, entries: f.lines.length, brokenAt: chain.brokenAt, reason: chain.reason };
    if (!this.key) return { valid: true, entries: f.count, ...(chain.unauthenticated ? { unauthenticatedLegacyEntries: chain.unauthenticated } : {}) };
    const { state, problem, latched, recovery } = this.assess(f);
    if (problem) return { valid: false, entries: f.count, reason: latched ? `integrity violation recorded: ${problem}` : problem };
    const legacy = state?.legacy;
    if (state && legacy !== undefined && legacy !== null && chain.unauthenticated > legacy) return { valid: false, entries: f.count, reason: `more unsigned entries (${chain.unauthenticated}) than the legacy entries recorded when signing started (${legacy})` };
    return {
      valid: true, entries: f.count,
      ...(chain.unauthenticated ? { unauthenticatedLegacyEntries: chain.unauthenticated } : {}),
      ...(recovery ? { pendingRecovery: recovery } : {}),
      ...(state?.incidents?.length ? { acknowledgedIncidents: state.incidents.length } : {}),
      anchored: Boolean(this.anchorFile && state),
    };
  }
}
