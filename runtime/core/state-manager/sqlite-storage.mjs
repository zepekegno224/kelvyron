// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// SQLite storage backend (node:sqlite, no external dependency). Same interface as FileStorage, plus
// writeItems(): only changed records are written, so write cost no longer grows with collection size.
// Integrity: each row stores the sha256 of its JSON, checked whenever the row is read.
// Concurrency: the same cross-process lock file as FileStorage serializes writers; each write is
// also one SQLite transaction, so a crash never leaves half a write. WAL mode lets readers proceed.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { withLock, ensureDir } from '../util/fs.mjs';
import { BootstrapError } from '../util/errors.mjs';
import { sha256, canonical } from '../util/ids.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const SCHEMA = `
CREATE TABLE IF NOT EXISTS collections (name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL, updated_at TEXT);
CREATE TABLE IF NOT EXISTS items (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (collection, id));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

let DatabaseSync;
async function loadSqlite() {
  if (DatabaseSync) return DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch {
    throw new BootstrapError('PROVIDER', `SQLite storage needs node:sqlite (Node 22.5 or later); this is Node ${process.version}`);
  }
  return DatabaseSync;
}
// Top-level load so the constructor can stay synchronous.
try { await loadSqlite(); } catch { /* reported when the backend is selected */ }

export const sqliteAvailable = () => Boolean(DatabaseSync);

export class SqliteStorage {
  constructor(paths, { file } = {}) {
    if (!DatabaseSync) throw new BootstrapError('PROVIDER', `SQLite storage needs node:sqlite (Node 22.5 or later); this is Node ${process.version}`);
    this.paths = paths; this.kind = 'sqlite';
    this.file = file ?? paths.stateDb ?? join(paths.base ?? join(paths.state, '..'), 'state.db');
    this.db = null; this.depth = 0;
  }

  // The database is opened lazily and only created by a write, so read-only commands (discover,
  // status before init) leave no file behind.
  open(create) {
    if (this.db) return this.db;
    if (!create && !existsSync(this.file)) return null;
    ensureDir(join(this.file, '..'));
    const db = new DatabaseSync(this.file);
    db.exec('PRAGMA busy_timeout = 15000;');
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(SCHEMA);
    this.db = db;
    this.q = {
      coll: db.prepare('SELECT name, schema_version, revision, updated_at FROM collections WHERE name = ?'),
      rows: db.prepare('SELECT id, data, hash FROM items WHERE collection = ?'),
      names: db.prepare('SELECT name FROM collections ORDER BY name'),
      upsert: db.prepare('INSERT INTO items (collection, id, data, hash) VALUES (?, ?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data, hash = excluded.hash'),
      del: db.prepare('DELETE FROM items WHERE collection = ? AND id = ?'),
      delAll: db.prepare('DELETE FROM items WHERE collection = ?'),
      setColl: db.prepare('INSERT INTO collections (name, schema_version, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET schema_version = excluded.schema_version, revision = excluded.revision, updated_at = excluded.updated_at'),
      dataVersion: db.prepare('PRAGMA data_version'),
    };
    return db;
  }

  close() { try { this.db?.close(); } catch { /* already closed */ } this.db = null; }

  // Rows are verified on read; the collection document carries verified: true so the state manager
  // does not recompute a whole-collection checksum.
  readCollection(name) {
    if (!this.open(false)) return null;
    const c = this.q.coll.get(name);
    if (!c) return null;
    const items = {};
    for (const r of this.q.rows.all(name)) {
      if (hash(r.data) !== r.hash) throw new BootstrapError('INTEGRITY', `State collection "${name}" failed its integrity check (record ${r.id})`, { collection: name, id: r.id });
      items[r.id] = JSON.parse(r.data);
    }
    return { schemaVersion: c.schema_version, collection: name, revision: c.revision, updatedAt: c.updated_at, items, verified: true };
  }

  // data_version changes whenever another connection commits, so out-of-band edits invalidate caches.
  stamp(name) {
    if (!this.open(false)) return 'missing';
    const c = this.q.coll.get(name);
    return c ? `rev:${c.revision}:${c.updated_at}:${this.q.dataVersion.get().data_version}` : 'missing';
  }

  inTransaction(fn) {
    this.open(true);
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* none open */ } throw e; }
  }

  // Incremental write: upserts and deletes only.
  writeItems(name, { upserts = [], deletes = [], revision, updatedAt, schemaVersion }) {
    this.inTransaction(() => {
      for (const item of upserts) { const data = JSON.stringify(item); this.q.upsert.run(name, item.id, data, hash(data)); }
      for (const id of deletes) this.q.del.run(name, id);
      this.q.setColl.run(name, schemaVersion, revision, updatedAt);
    });
  }

  // Whole-collection write, used by imports and by callers that replace a collection.
  writeCollection(name, doc) {
    this.inTransaction(() => {
      this.q.delAll.run(name);
      for (const [id, item] of Object.entries(doc.items)) { const data = JSON.stringify({ ...item, id: item.id ?? id }); this.q.upsert.run(name, id, data, hash(data)); }
      this.q.setColl.run(name, doc.schemaVersion, doc.revision, doc.updatedAt);
    });
  }

  listCollections() { return this.open(false) ? this.q.names.all().map((r) => r.name) : []; }

  lock(fn) {
    if (this.depth > 0) { this.depth++; try { return fn(); } finally { this.depth--; } }
    return withLock(join(this.paths.locks, 'state.lock'), () => { this.depth++; try { return fn(); } finally { this.depth--; } }, { timeoutMs: 15000 });
  }

  snapshot(id) {
    const dir = join(this.paths.checkpoints, id);
    ensureDir(dir);
    const target = join(dir, 'state.db');
    this.open(true);
    this.db.prepare('VACUUM INTO ?').run(target);
    return dir;
  }

  restore(id) {
    const src = join(this.paths.checkpoints, id, 'state.db');
    if (!existsSync(src)) {
      const fileSnap = existsSync(join(this.paths.checkpoints, id, 'state'));
      throw new BootstrapError('NOT_FOUND', fileSnap ? `Checkpoint ${id} was taken with file storage; switch storage.backend to file to restore it` : `Checkpoint ${id} not found`);
    }
    this.open(true);
    this.db.prepare('ATTACH DATABASE ? AS snap').run(src);
    try {
      this.inTransaction(() => {
        this.db.exec('DELETE FROM items; DELETE FROM collections;');
        this.db.exec('INSERT INTO collections SELECT * FROM snap.collections; INSERT INTO items SELECT * FROM snap.items;');
      });
    } finally { this.db.exec('DETACH DATABASE snap'); }
  }
}

// Copies every collection from one storage to another (used by "bootstrap state migrate-storage").
export function copyStorage(from, to) {
  const copied = [];
  for (const name of from.listCollections()) {
    const doc = from.readCollection(name);
    if (!doc) continue;
    const { verified: _v, ...clean } = doc;
    to.writeCollection(name, { ...clean, checksum: sha256(canonical(clean.items)) });
    copied.push({ collection: name, items: Object.keys(doc.items).length, revision: doc.revision });
  }
  return copied;
}
