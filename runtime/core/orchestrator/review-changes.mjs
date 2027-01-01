// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// What changed in one file of a task that waits for a person, to read before they decide.
//
// The comparison is between the file as it is now and the last version saved in git (HEAD). What was
// already changed and not committed before the task is therefore in it too: the page says so. The
// person names a file by its place in the lists of the review, never by a path, so nothing else in
// the folder can be read this way. The file is never followed through a link and never run: git only
// gives the stored bytes (ls-tree, cat-file), without the filters, text converters or diff programs a
// repository can name. Known forms of secrets are masked after the comparison, line by line, so a
// change inside a masked value still shows as a change.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { lstatSync, readlinkSync } from 'node:fs';
import { KelvyronError } from '../util/errors.mjs';
import { confinedPath, readRegularFile } from '../util/fs.mjs';
import { canonical } from '../util/ids.mjs';
import { diffLines, hunksOf } from '../util/line-diff.mjs';
import { isSecretFile, redactString } from '../../security/secret-redaction.mjs';

export const CHANGE_LIMITS = Object.freeze({ bytes: 512 * 1024, lines: 20_000, shown: 1500, chars: 400_000, line: 4000, gitMs: 8000 });
const GIT_ENV = { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' };
// Entries of the lists that are not files (task-review.mjs, workspace-manifest.mjs).
const NOTE = /^\[(manifest incomplete|more files, not listed here: [^\]]*)\]$/;
// git's own folder can hold an access token in its configuration.
const hidden = (rel) => isSecretFile(rel) || /^\.git(\/|$)/.test(rel);

// The fingerprint of a file goes to the browser and comes back with the decision. Keyed with a value
// that never leaves this process: it says nothing about a masked secret.
const KEY = randomBytes(32);
const mark = (v) => createHmac('sha256', KEY).update(v).digest('hex');

function git(args, { cwd, env, maxBytes }) {
  return new Promise((done) => {
    const c = spawn('git', args, { cwd, env: { ...env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let size = 0; let err = ''; let failed = false;
    const t = setTimeout(() => { failed = true; c.kill('SIGKILL'); }, CHANGE_LIMITS.gitMs);
    c.stdout.on('data', (d) => { size += d.length; if (size > maxBytes) { failed = true; c.kill('SIGKILL'); } else out.push(d); });
    c.stderr.on('data', (d) => { if (err.length < 4096) err += d; });
    c.on('error', () => { clearTimeout(t); done({ ok: false, none: false }); });
    c.on('close', (status) => { clearTimeout(t); done({ ok: !failed && status === 0, out: Buffer.concat(out), none: !failed && /not a git repository|not a valid object name|does not have any commits/i.test(err) }); });
  });
}

const KINDS = { 120000: 'LINK', 160000: 'FOLDER' };
/** The file in the last saved version: { base: GIT | NEW | NO_GIT | UNKNOWN, entry, buf }. */
async function savedVersion(root, rel, env) {
  const tree = await git(['--literal-pathspecs', 'ls-tree', '-z', '-l', 'HEAD', '--', rel], { cwd: root, env, maxBytes: 64 * 1024 });
  if (!tree.ok) return { base: tree.none ? 'NO_GIT' : 'UNKNOWN', entry: null, buf: null };
  const line = tree.out.toString('utf8').split('\0')[0];
  const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64}) +(\d+|-)\t/.exec(line);
  if (!m) return line ? { base: 'UNKNOWN', entry: null, buf: null } : { base: 'NEW', entry: null, buf: null };
  const entry = { kind: m[2] === 'blob' ? KINDS[m[1]] ?? 'FILE' : 'FOLDER', executable: m[1] === '100755', size: m[4] === '-' ? 0 : Number(m[4]), target: null };
  if (m[2] !== 'blob' || entry.size > CHANGE_LIMITS.bytes || hidden(rel)) return { base: 'GIT', entry, buf: null };
  const blob = await git(['cat-file', 'blob', m[3]], { cwd: root, env, maxBytes: CHANGE_LIMITS.bytes });
  if (!blob.ok) return { base: 'UNKNOWN', entry: null, buf: null };
  if (entry.kind === 'LINK') entry.target = blob.out.toString('utf8');
  return { base: 'GIT', entry, buf: blob.out };
}

/** The file as it is now: { entry, buf, unreadable, mark }. entry is null when it is gone. */
function currentVersion(root, rel) {
  let file;
  // The name was not readable text when it was listed: the file cannot be found by it.
  if (rel.includes('\uFFFD')) return { entry: { kind: 'SPECIAL', executable: false, size: 0, target: null }, buf: null, unreadable: true, mark: mark(canonical(['NAME', rel])) };
  // A folder above it became a link: what is behind is not the project.
  try { file = confinedPath(root, rel); } catch {
    let st; let target = null;
    try { const p = `${root}/${rel}`; st = lstatSync(p); target = st.isSymbolicLink() ? readlinkSync(p) : null; } catch { /* gone */ }
    // Only the last part is a link: where it leads is what there is to read.
    if (target !== null && linkFree(root, rel)) return { entry: { kind: 'LINK', executable: false, size: 0, target }, buf: null, unreadable: false, mark: mark(canonical(['LINK', target])) };
    return { entry: { kind: 'SPECIAL', executable: false, size: 0, target: null }, buf: null, unreadable: true, mark: mark(canonical(['BEHIND_LINK', rel])) };
  }
  let st;
  try { st = lstatSync(file); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { entry: null, buf: null, unreadable: false, mark: mark('GONE') };
    return { entry: { kind: 'SPECIAL', executable: false, size: 0, target: null }, buf: null, unreadable: true, mark: mark(canonical(['UNREADABLE', rel])) };
  }
  const kind = st.isFile() ? 'FILE' : st.isDirectory() ? 'FOLDER' : 'SPECIAL';
  const entry = { kind, executable: kind === 'FILE' && (st.mode & 0o111) !== 0, size: kind === 'FILE' ? st.size : 0, target: null };
  const meta = [kind, st.mode, kind === 'FILE' ? st.size : 0];
  if (kind !== 'FILE') return { entry, buf: null, unreadable: false, mark: mark(canonical(meta)) };
  // Not shown, so known by its dates only: ctime changes with every write.
  const dated = () => mark(canonical([...meta, st.mtimeMs, st.ctimeMs, st.ino]));
  if (hidden(rel) || st.size > CHANGE_LIMITS.bytes) return { entry, buf: null, unreadable: false, mark: dated() };
  const r = readRegularFile(file, { maxBytes: CHANGE_LIMITS.bytes, noFollow: true });
  if (!r.buf) return { entry, buf: null, unreadable: true, mark: dated() };
  return { entry, buf: r.buf, unreadable: false, mark: mark(Buffer.concat([Buffer.from(`${canonical(meta)}\n`), r.buf])) };
}
function linkFree(root, rel) {
  const up = rel.split('/').slice(0, -1).join('/');
  if (!up) return true;
  try { confinedPath(root, up); return true; } catch { return false; }
}

function decode(buf) {
  if (buf === null) return '';
  if (buf.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return null; }
}
const linesOf = (text) => { const l = text.split('\n'); if (l.at(-1) === '') l.pop(); return l; };

// Masked line by line, with the same number of lines as the text. A value can start on the line after
// its name, so each line is read with the one before. A private key covers several lines: only lines
// that look like one are masked with it, so a false first line cannot hide the code that follows.
const KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/; const KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;
const KEY_BODY = /^[\s"'`+]*([A-Za-z0-9+/=]*(\\n)?|(Proc-Type|DEK-Info): [A-Za-z0-9,-]+)[\s"'`+,]*$/;
const KEY_MASK = '[REDACTED:PRIVATE_KEY]';
function masker(lines, env) {
  const key = new Map(); let open = false;
  lines.forEach((l, i) => {
    if (open && KEY_END.test(l)) { key.set(i, KEY_MASK + l.slice(KEY_END.exec(l).index + KEY_END.exec(l)[0].length)); open = false; return; }
    if (open && KEY_BODY.test(l)) { key.set(i, KEY_MASK); return; }
    open = KEY_BEGIN.test(l) && !KEY_END.test(l);
    if (open) key.set(i, l.slice(0, KEY_BEGIN.exec(l).index) + KEY_MASK);
  });
  return (i) => {
    const line = key.get(i) ?? lines[i];
    let p = i - 1;
    while (p >= 0 && !lines[p].trim()) p--;
    return p < 0 ? redactString(line, { env }) : redactString(`${lines[p]}\n${line}`, { env }).split('\n').at(-1);
  };
}

const nothing = { hunks: [], added: 0, removed: 0, notShown: 0, masked: 0, lastBreak: false };
function compare(before, after, whole, env) {
  const a = linesOf(before); const b = linesOf(after);
  // Without an earlier version there is no change to point at: the whole text, as it is.
  const script = whole ? b.map((_, i) => ({ op: ' ', a: null, b: i })) : diffLines(a, b);
  const parts = whole ? (script.length ? [script] : []) : hunksOf(script);
  // Windows line ends everywhere are layout; one that appears or goes away is shown as it is.
  const crlf = (l) => l.every((x) => x.endsWith('\r'));
  const plain = crlf([...a, ...b]) ? (s) => s.slice(0, -1) : (s) => s;
  const sides = { a: masker(a, env), b: masker(b, env) };
  const hunks = []; let shown = 0; let chars = 0; let masked = 0; let notShown = 0;
  for (const part of parts) {
    const lines = [];
    for (const l of part) {
      if (shown >= CHANGE_LIMITS.shown || chars >= CHANGE_LIMITS.chars) { notShown++; continue; }
      const side = l.op === '-' ? 'a' : 'b'; const raw = (side === 'a' ? a : b)[l[side]];
      const safe = sides[side](l[side]); const text = plain(safe);
      if (safe !== raw) masked++;
      lines.push({ op: l.op, before: l.a === null ? null : l.a + 1, after: l.b === null ? null : l.b + 1, text: text.slice(0, CHANGE_LIMITS.line), cut: Math.max(0, text.length - CHANGE_LIMITS.line) });
      shown++; chars += Math.min(text.length, CHANGE_LIMITS.line);
    }
    if (lines.length) hunks.push({ lines });
  }
  return { hunks, notShown, masked, added: script.filter((l) => l.op === '+').length, removed: script.filter((l) => l.op === '-').length,
    lastBreak: !whole && before !== after && before.endsWith('\n') !== after.endsWith('\n') && a.length > 0 && b.length > 0 };
}

/** The path behind a place in the lists of a review ({ sensitive, changed }, task-review.mjs personReview). */
export function reviewFile(review, { list, index } = {}) {
  const files = list === 'sensitive' || list === 'changed' ? review[list] : null;
  if (!files || !Number.isInteger(index) || index < 0 || index >= files.length) throw new KelvyronError('VALIDATION', 'This file is not in the lists of this review.');
  return files[index];
}

/** The folder the task worked in. */
export const reviewRoot = (rt, t) => t.result?.verification?.worktree ?? rt.root;

/** What identifies the file as it is now. */
export const fileMark = (root, rel) => (NOTE.test(rel) ? mark('NOTE') : currentVersion(root, rel).mark);

/**
 * { file, base, before, after, content, hunks, added, removed, notShown, masked, lastBreak, sha256 }
 * base: GIT (compared with the last saved version), NEW (that version does not have it), NO_GIT (no
 * saved version at all), UNKNOWN (git did not answer). before, after: { kind, executable, size,
 * target } or null. content: TEXT, SECRET, TOO_LARGE, BINARY, UNREADABLE, NONE (no text on either
 * side: a folder, a link, a file that is gone), NOTE (a remark of KELVYRON, not a file).
 */
export async function fileChange(root, rel, { env = process.env } = {}) {
  if (NOTE.test(rel)) return { file: rel, base: 'UNKNOWN', before: null, after: null, content: 'NOTE', ...nothing, sha256: mark('NOTE') };
  const now = currentVersion(root, rel);
  const saved = await savedVersion(root, rel, env);
  const clean = (e) => e && { ...e, target: e.target === null ? null : redactString(e.target, { env }).slice(0, 1000) };
  const answer = (content, more = nothing) => ({ file: rel, base: saved.base, before: clean(saved.entry), after: clean(now.entry), content, ...more, sha256: now.mark });
  const files = [saved.entry, now.entry].filter((e) => e?.kind === 'FILE');
  if (now.unreadable) return answer('UNREADABLE');
  if (!files.length) return answer('NONE');
  if (hidden(rel)) return answer('SECRET');
  if (files.some((e) => e.size > CHANGE_LIMITS.bytes)) return answer('TOO_LARGE');
  const before = decode(saved.entry?.kind === 'FILE' ? saved.buf : null); const after = decode(now.entry?.kind === 'FILE' ? now.buf : null);
  if (before === null || after === null) return answer('BINARY');
  if ([before, after].some((x) => linesOf(x).length > CHANGE_LIMITS.lines)) return answer('TOO_LARGE');
  return answer('TEXT', compare(before, after, saved.base === 'NO_GIT' || saved.base === 'UNKNOWN', env));
}
