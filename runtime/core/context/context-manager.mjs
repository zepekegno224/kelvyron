// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// AI Context Management: collects candidate context items, filters secrets and secret files, ranks
// by relevance to the task, compresses to a character budget, and records a versioned, hashed
// context package so prompts are reproducible and auditable. Whole repositories are never sent.
import { readFileSync, statSync } from 'node:fs';
import { readRegularFile } from '../util/fs.mjs';
import { relative } from 'node:path';
import { sha256, now, newId } from '../util/ids.mjs';
import { redactString, isSecretFile } from '../../security/secret-redaction.mjs';

const tokenize = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

export class ContextManager {
  constructor({ state, root, budgetChars = 48000, ttlMs = 24 * 3600 * 1000 }) { this.state = state; this.root = root; this.budget = budgetChars; this.ttlMs = ttlMs; }

  fileItem(path, { priority = 1, maxChars = 6000 } = {}) {
    const rel = relative(this.root, path);
    if (isSecretFile(rel)) return { ref: `file:${rel}`, excluded: 'secret file' };
    let text;
    const r = readRegularFile(path, { maxBytes: 2_000_000 }); if (!r.buf) return { ref: `file:${rel}`, excluded: r.missing ? 'ENOENT' : r.notRegular ? 'not a regular file' : r.tooLarge ? 'too large' : 'unreadable' }; text = r.buf.toString('utf8');
    if (text.includes('\u0000')) return { ref: `file:${rel}`, excluded: 'binary' };
    return { ref: `file:${rel}`, kind: 'file', priority, text: text.length > maxChars ? `${text.slice(0, maxChars)}\n[... truncated ${text.length - maxChars} chars]` : text };
  }

  // items: [{ref, kind, text, priority}] ; query: task text used for relevance.
  build({ taskId, query, items, budgetChars = this.budget, isolationKey }) {
    const q = tokenize(query);
    const included = []; const excluded = [];
    const scored = items.filter((i) => { if (i.excluded) { excluded.push({ ref: i.ref, reason: i.excluded }); return false; } return true; })
      .map((i) => {
        const words = tokenize(`${i.ref} ${i.text.slice(0, 4000)}`);
        let overlap = 0; for (const w of q) if (words.has(w)) overlap++;
        return { ...i, relevance: (i.priority ?? 1) * 10 + overlap };
      }).sort((a, b) => b.relevance - a.relevance);
    let used = 0;
    for (const i of scored) {
      const clean = redactString(i.text);
      const remaining = budgetChars - used;
      if (remaining < 200) { excluded.push({ ref: i.ref, reason: 'budget exhausted' }); continue; }
      const text = clean.length > remaining ? `${clean.slice(0, remaining - 40)}\n[... compressed to fit budget]` : clean;
      used += text.length;
      included.push({ ref: i.ref, kind: i.kind, relevance: i.relevance, chars: text.length, redacted: clean !== i.text, text });
    }
    const pkg = { id: newId('ctx'), taskId: taskId ?? null, isolationKey: isolationKey ?? taskId ?? null, createdAt: now(), expiresAt: new Date(Date.now() + this.ttlMs).toISOString(),
      version: 1, budgetChars, usedChars: used, hash: sha256(included.map((i) => i.ref + i.text).join('\n')), included: included.map(({ text, ...m }) => m), excluded };
    this.state?.put('contexts', pkg);
    return { ...pkg, text: included.map((i) => `### ${i.ref}\n${i.text}`).join('\n\n') };
  }

  valid(id) {
    const p = this.state.get('contexts', id);
    return Boolean(p && Date.parse(p.expiresAt) > Date.now());
  }
}
