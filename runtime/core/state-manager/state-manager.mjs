// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Canonical persistent state. One JSON document per collection under .bootstrap/state, written
// atomically, guarded by a cross-process lock, schema-validated, revisioned and checksummed.
// Checkpoints are full snapshots that can be listed, verified and restored.
import { existsSync, readdirSync, cpSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, readJson, withLock, ensureDir } from '../util/fs.mjs';
import { sha256, canonical, now, newId } from '../util/ids.mjs';
import { BootstrapError } from '../util/errors.mjs';
import { validate } from '../util/schema.mjs';

export const STATE_SCHEMA_VERSION = 1;

// Storage adapter interface. FileStorage is the initial backend; other backends (SQLite, PostgreSQL)
// implement the same five methods: readCollection, writeCollection, listCollections, lock, snapshot/restore.
export class FileStorage {
  constructor(paths) { this.paths = paths; }
  file(name) { return join(this.paths.state, `${name}.json`); }
  readCollection(name) { return readJson(this.file(name), null); }
  // Identity of the file on disk. Writes replace the file by rename, so any change (ours, another
  // process, a manual edit) changes inode or mtime and invalidates cached parses.
  stamp(name) {
    try { const st = statSync(this.file(name), { bigint: true }); return `${st.ino}:${st.mtimeNs}:${st.size}`; } catch { return 'missing'; }
  }
  writeCollection(name, doc) { atomicWriteJson(this.file(name), doc); }
  listCollections() { return existsSync(this.paths.state) ? readdirSync(this.paths.state).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : []; }
  lock(fn) { return withLock(join(this.paths.locks, 'state.lock'), fn, { timeoutMs: 15000 }); }
  snapshot(id) {
    const dir = join(this.paths.checkpoints, id);
    ensureDir(dir);
    if (existsSync(this.paths.state)) cpSync(this.paths.state, join(dir, 'state'), { recursive: true });
    else ensureDir(join(dir, 'state'));
    return dir;
  }
  restore(id) {
    const src = join(this.paths.checkpoints, id, 'state');
    if (!existsSync(src)) throw new BootstrapError('NOT_FOUND', `Checkpoint ${id} not found`);
    rmSync(this.paths.state, { recursive: true, force: true });
    cpSync(src, this.paths.state, { recursive: true });
  }
}

const checksum = (items) => sha256(canonical(items));

function copyOnReadView(base) {
  const touched = new Map(); const deleted = new Set();
  const has = (k) => touched.has(k) || (!deleted.has(k) && Object.hasOwn(base, k));
  const get = (k) => {
    if (typeof k !== 'string') return undefined;
    if (touched.has(k)) return touched.get(k);
    if (deleted.has(k) || !Object.hasOwn(base, k)) return undefined;
    const c = structuredClone(base[k]); touched.set(k, c); return c;
  };
  const proxy = new Proxy({}, {
    get: (_t, k) => get(k),
    set: (_t, k, v) => { if (typeof k !== 'string') return false; if (v?.id === undefined && v && typeof v === 'object') v.id = k; touched.set(k, v); deleted.delete(k); return true; },
    deleteProperty: (_t, k) => { touched.delete(k); deleted.add(k); return true; },
    has: (_t, k) => typeof k === 'string' && has(k),
    ownKeys: () => [...new Set([...Object.keys(base).filter((k) => !deleted.has(k)), ...touched.keys()])],
    getOwnPropertyDescriptor: (_t, k) => (has(k) ? { value: get(k), enumerable: true, configurable: true, writable: true } : undefined),
  });
  return { proxy, touched, deleted };
}

export class StateManager {
  constructor({ storage, schemas = {}, audit, logger }) {
    this.storage = storage; this.schemas = schemas; this.audit = audit; this.logger = logger; this.cache = new Map();
  }

  // Parsed and integrity-checked collections are cached per file stamp; the cache never serves a
  // document whose file changed since it was verified. Callers get copies, never cached objects.
  readDocShared(name) {
    const stamp = this.storage.stamp?.(name);
    const hit = stamp && stamp !== 'missing' ? this.cache.get(name) : null;
    if (hit && hit.stamp === stamp) return hit.doc;
    const doc = this.readDocFresh(name);
    if (stamp && stamp !== 'missing') this.cache.set(name, { stamp, doc });
    return doc;
  }
  readDoc(name) { return structuredClone(this.readDocShared(name)); }

  readDocFresh(name) {
    const doc = this.storage.readCollection(name);
    if (!doc) return { schemaVersion: STATE_SCHEMA_VERSION, collection: name, revision: 0, updatedAt: null, checksum: checksum({}), items: {} };
    if (doc.verified) { delete doc.verified; return doc; }
    if (doc.checksum !== checksum(doc.items)) throw new BootstrapError('INTEGRITY', `State collection "${name}" failed its integrity check`, { collection: name });
    return doc;
  }

  get(name, id) { const it = this.readDocShared(name).items[id]; return it ? structuredClone(it) : null; }
  list(name, filter) {
    const items = Object.values(this.readDocShared(name).items);
    return structuredClone(filter ? items.filter(filter) : items);
  }
  revision(name) { return this.readDocShared(name).revision; }

  validateItem(name, item) {
    const schema = this.schemas[name];
    if (!schema) return;
    const errors = validate(schema, item);
    if (errors.length) throw new BootstrapError('VALIDATION', `Invalid ${name} record ${item?.id ?? ''}`, { errors });
  }

  // All writes go through transact(): lock, read, mutate, validate, write. expectedRevisions enables
  // optimistic concurrency checks for callers that read earlier outside the lock.
  transact(names, fn, { expectedRevisions } = {}) {
    if (this.storage.writeItems) return this.transactIncremental(names, fn, { expectedRevisions });
    return this.storage.lock(() => {
      const docs = Object.fromEntries(names.map((n) => [n, this.readDocShared(n)]));
      if (expectedRevisions) {
        for (const [n, rev] of Object.entries(expectedRevisions)) {
          if (docs[n].revision !== rev) throw new BootstrapError('CONFLICT', `State "${n}" changed (revision ${docs[n].revision}, expected ${rev})`);
        }
      }
      const items = Object.fromEntries(names.map((n) => [n, structuredClone(docs[n].items)]));
      const result = fn(items);
      for (const n of names) {
        // Only changed or new records are validated; unchanged collections are not rewritten.
        const before = docs[n].items; let changed = Object.keys(before).some((id) => !(id in items[n]));
        for (const [id, item] of Object.entries(items[n])) {
          if (before[id] !== undefined && JSON.stringify(before[id]) === JSON.stringify(item)) continue;
          changed = true; this.validateItem(n, item);
        }
        if (!changed) continue;
        const doc = { schemaVersion: STATE_SCHEMA_VERSION, collection: n, revision: docs[n].revision + 1, updatedAt: now(), checksum: checksum(items[n]), items: items[n] };
        this.storage.writeCollection(n, doc);
        const stamp = this.storage.stamp?.(n);
        if (stamp && stamp !== 'missing') this.cache.set(n, { stamp, doc: JSON.parse(JSON.stringify(doc)) });
      }
      return result;
    });
  }

  // Incremental variant for storages that write single records (SQLite). The callback sees each
  // collection through a copy-on-read view: a record is cloned only when it is accessed, and only
  // accessed, assigned or deleted records are compared, validated and written.
  transactIncremental(names, fn, { expectedRevisions } = {}) {
    return this.storage.lock(() => {
      const docs = Object.fromEntries(names.map((n) => [n, this.readDocShared(n)]));
      if (expectedRevisions) {
        for (const [n, rev] of Object.entries(expectedRevisions)) {
          if (docs[n].revision !== rev) throw new BootstrapError('CONFLICT', `State "${n}" changed (revision ${docs[n].revision}, expected ${rev})`);
        }
      }
      const views = {}; const tracks = {};
      for (const n of names) { const v = copyOnReadView(docs[n].items); views[n] = v.proxy; tracks[n] = v; }
      const result = fn(views);
      for (const n of names) {
        const before = docs[n].items; const { touched, deleted } = tracks[n];
        const upserts = [];
        for (const [id, item] of touched) {
          if (before[id] !== undefined && JSON.stringify(before[id]) === JSON.stringify(item)) continue;
          this.validateItem(n, item); upserts.push(item);
        }
        const deletes = [...deleted].filter((id) => before[id] !== undefined);
        if (!upserts.length && !deletes.length) continue;
        const revision = docs[n].revision + 1; const updatedAt = now();
        const clean = upserts.map((it) => JSON.parse(JSON.stringify(it)));
        this.storage.writeItems(n, { upserts: clean, deletes, revision, updatedAt, schemaVersion: STATE_SCHEMA_VERSION });
        // Update the cached document in place so the next read needs no full reload.
        const doc = docs[n];
        for (const it of clean) doc.items[it.id] = it;
        for (const id of deletes) delete doc.items[id];
        doc.revision = revision; doc.updatedAt = updatedAt;
        this.cache.set(n, { stamp: this.storage.stamp(n), doc });
      }
      return result;
    });
  }

  put(name, item) {
    if (!item?.id) throw new BootstrapError('VALIDATION', `${name} record requires an id`);
    return this.transact([name], (s) => { s[name][item.id] = item; return item; });
  }
  update(name, id, fn) {
    return this.transact([name], (s) => {
      const cur = s[name][id];
      if (!cur) throw new BootstrapError('NOT_FOUND', `${name} ${id} not found`);
      s[name][id] = fn(structuredClone(cur)) ?? cur;
      return s[name][id];
    });
  }
  // Singleton documents (project profile, project record) are stored under id "current".
  getSingleton(name) { return this.get(name, 'current'); }
  setSingleton(name, value) { return this.put(name, { ...value, id: 'current' }); }

  checkpoint(label = 'manual') {
    return this.storage.lock(() => {
      const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${newId('ckp').slice(-8)}`;
      const dir = this.storage.snapshot(id);
      atomicWriteJson(join(dir, 'checkpoint.json'), { id, label, createdAt: now(), collections: this.storage.listCollections() });
      this.audit?.record('state.checkpoint', { id, label });
      return { id, label };
    });
  }
  listCheckpoints() {
    const dir = this.storage.paths.checkpoints;
    if (!existsSync(dir)) return [];
    return readdirSync(dir).sort().map((d) => readJson(join(dir, d, 'checkpoint.json'), { id: d, label: 'unknown' }));
  }
  restoreCheckpoint(id) {
    this.storage.lock(() => this.storage.restore(id));
    this.audit?.record('state.restore', { id });
  }

  verifyIntegrity() {
    const results = [];
    for (const name of this.storage.listCollections()) {
      try {
        const doc = this.readDoc(name);
        const invalid = Object.values(doc.items).flatMap((it) => validate(this.schemas[name] ?? {}, it));
        results.push({ collection: name, status: invalid.length ? 'FAIL' : 'PASS', revision: doc.revision, errors: invalid.slice(0, 5) });
      } catch (e) {
        results.push({ collection: name, status: 'FAIL', errors: [e.message] });
      }
    }
    return results;
  }
}
