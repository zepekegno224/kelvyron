// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The content of one changed file, as a person reads it before they decide
// (runtime/core/orchestrator/review-changes.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, initRepo } from '../helpers.mjs';
import { fileChange, fileMark, reviewFile, CHANGE_LIMITS } from '../../runtime/core/orchestrator/review-changes.mjs';

const git = (dir, ...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
const shown = (r) => r.hunks.flatMap((h) => h.lines.map((l) => `${l.op}${l.text}`));
async function folder(files, fn) {
  const t = tempDir('bs-changes-');
  initRepo(t.dir, files);
  const write = (f, c) => { mkdirSync(join(t.dir, f, '..'), { recursive: true }); writeFileSync(join(t.dir, f), c); };
  try { await fn({ dir: t.dir, write, at: (f) => fileChange(t.dir, f, { env: process.env }) }); } finally { t.cleanup(); }
}

test('changed, new, deleted and unchanged files against the last saved version, staged or not', () => folder({ 'a.txt': 'one\ntwo\nthree\n', 'gone.txt': 'x\ny\n', 'same.txt': 's\n' }, async ({ dir, write, at }) => {
  write('a.txt', 'one\n2\nthree\n'); git(dir, 'add', 'a.txt'); write('été/né w.txt', 'hello\n'); rmSync(join(dir, 'gone.txt'));
  const a = await at('a.txt');
  assert.deepEqual([a.base, a.content, a.added, a.removed, shown(a)], ['GIT', 'TEXT', 1, 1, [' one', '-two', '+2', ' three']]);
  assert.deepEqual(a.hunks[0].lines.map((l) => [l.before, l.after]), [[1, 1], [2, null], [null, 2], [3, 3]]);
  const n = await at('été/né w.txt');
  assert.deepEqual([n.base, n.before, n.after.kind, shown(n)], ['NEW', null, 'FILE', ['+hello']]);
  const g = await at('gone.txt');
  assert.deepEqual([g.base, g.after, shown(g)], ['GIT', null, ['-x', '-y']]);
  const s = await at('same.txt');
  assert.deepEqual([s.content, s.hunks], ['TEXT', []]);
  const never = await at('never.txt');
  assert.deepEqual([never.base, never.before, never.after, never.content], ['NEW', null, null, 'NONE']);
}));

test('a project in a folder of its repository, a folder without git, a repository without a saved version', async () => {
  await folder({ 'app/a.txt': 'one\n', 'a.txt': 'other\n' }, async ({ dir, write }) => {
    write('app/a.txt', 'two\n');
    assert.deepEqual(shown(await fileChange(join(dir, 'app'), 'a.txt')), ['-one', '+two']);
  });
  const t = tempDir('bs-changes-');
  try {
    writeFileSync(join(t.dir, 'a.txt'), 'one\n');
    for (const init of [false, true]) {
      if (init) git(t.dir, 'init', '-q');
      const r = await fileChange(t.dir, 'a.txt', { env: { ...process.env, GIT_CEILING_DIRECTORIES: join(t.dir, '..') } });
      assert.deepEqual([r.base, shown(r), r.added], ['NO_GIT', [' one'], 0], 'the whole text, and nothing called added');
    }
  } finally { t.cleanup(); }
});

test('secrets are masked, and a change inside one still shows', () => folder({ 'c.js': 'const password = "first-value-1";\n', '.npmrc': 'a=b\n' }, async ({ write, at }) => {
  const pem = (k, e) => `-----${k} PRIVATE KEY-----${e}`;
  write('c.js', `const password = "second-value-2";\nkey = sk-ant-abcdefghijklmnop\ntoken:\n\n  on-the-next-line\n${pem('BEGIN', '\nMIIEvAIBADANBgkq\nhkiG9w0BAQEFAASC\n')}${pem('END', ' after')}\n`);
  const c = await at('c.js'); const all = JSON.stringify(c);
  for (const s of ['first-value-1', 'second-value-2', 'sk-ant-abc', 'on-the-next-line', 'MIIEvA', 'hkiG9w']) assert.ok(!all.includes(s), s);
  assert.deepEqual(shown(c).slice(0, 2), ['-const password = "[REDACTED:CREDENTIAL]"', '+const password = "[REDACTED:CREDENTIAL]"'].map((l) => `${l};`));
  assert.equal(c.masked, 8); assert.equal(c.added, 9);
  // A false first line of a key does not hide the code that follows.
  write('c.js', `// ${pem('BEGIN', '')}\nrequire("child_process").exec("x");\n`);
  assert.ok(shown(await at('c.js')).includes('+require("child_process").exec("x");'));
  write('.npmrc', 'registry=https://example.test/\n'); write('.env', 'A=secret-of-env\n'); write('.git/config.worktree', 'x = y\n');
  for (const f of ['.npmrc', '.env', '.git/config.worktree']) {
    const r = await at(f);
    assert.deepEqual([r.content, r.hunks], ['SECRET', []], f); assert.ok(!JSON.stringify(r).includes('example.test'));
  }
}));

test('a link is named and never followed, in the file or in a folder above it', () => folder({ 'a.txt': 'one\n', 'sub/b.txt': 'b\n' }, async ({ dir, write, at }) => {
  const out = tempDir('bs-outside-');
  try {
    writeFileSync(join(out.dir, 'b.txt'), 'OUTSIDE\n');
    rmSync(join(dir, 'a.txt')); symlinkSync(join(out.dir, 'b.txt'), join(dir, 'a.txt'));
    const a = await at('a.txt');
    assert.deepEqual([a.before.kind, a.after.kind, a.after.target, shown(a)], ['FILE', 'LINK', join(out.dir, 'b.txt'), ['-one']]);
    rmSync(join(dir, 'sub'), { recursive: true }); symlinkSync(out.dir, join(dir, 'sub'));
    const b = await at('sub/b.txt');
    assert.deepEqual([b.content, b.hunks], ['UNREADABLE', []]);
    assert.ok(!JSON.stringify([a, b]).includes('OUTSIDE'));
    // Behind a link, even the target of another link is not told.
    symlinkSync('/somewhere/else', join(out.dir, 'l'));
    const l = await at('sub/l');
    assert.deepEqual([l.content, l.after.kind, l.after.target], ['UNREADABLE', 'SPECIAL', null]);
    for (const f of ['../x', '/etc/hostname']) assert.equal((await at(f)).content, 'UNREADABLE', f);
    write('dir/x', 'x'); assert.deepEqual([(await at('dir')).after.kind, (await at('dir')).content], ['FOLDER', 'NONE']);
    execFileSync('mkfifo', [join(dir, 'pipe')]);
    assert.deepEqual([(await at('pipe')).after.kind, (await at('pipe')).content], ['SPECIAL', 'NONE']);
  } finally { out.cleanup(); }
}));

test('made executable, last line break, Windows line ends, hidden characters kept in the data', () => folder({ 'run.sh': 'echo\n', 'end.txt': 'a\n', 'win.txt': 'a\r\nb\r\n', 'mix.txt': 'a\n' }, async ({ dir, write, at }) => {
  chmodSync(join(dir, 'run.sh'), 0o755);
  const x = await at('run.sh');
  assert.deepEqual([x.before.executable, x.after.executable, x.hunks], [false, true, []]);
  write('end.txt', 'a');
  assert.deepEqual([(await at('end.txt')).lastBreak, (await at('end.txt')).hunks], [true, []]);
  write('win.txt', 'a\r\nc\r\n'); write('mix.txt', 'a\r\n\u202Eb\n');
  assert.deepEqual(shown(await at('win.txt')), [' a', '-b', '+c']);
  assert.deepEqual(shown(await at('mix.txt')), ['-a', '+a\r', '+\u202Eb'], 'the page makes them visible');
}));

test('too large, binary, very long: said, never cut in silence', () => folder({ 'a.txt': 'a\n', 'big.txt': 'x'.repeat(CHANGE_LIMITS.bytes + 1) }, async ({ write, at }) => {
  write('big.txt', 'small\n'); assert.equal((await at('big.txt')).content, 'TOO_LARGE');
  write('bin', Buffer.from([1, 0, 2])); assert.equal((await at('bin')).content, 'BINARY');
  write('latin', Buffer.from([0x63, 0xe9])); assert.equal((await at('latin')).content, 'BINARY');
  write('lines', 'x\n'.repeat(CHANGE_LIMITS.lines + 1)); assert.equal((await at('lines')).content, 'TOO_LARGE');
  write('a.txt', `${'y\n'.repeat(CHANGE_LIMITS.shown + 10)}`);
  const a = await at('a.txt');
  assert.deepEqual([shown(a).length, a.notShown, a.added], [CHANGE_LIMITS.shown, 11, CHANGE_LIMITS.shown + 10]);
  write('a.txt', `a\n${'z'.repeat(CHANGE_LIMITS.line + 7)}\n`);
  assert.equal((await at('a.txt')).hunks[0].lines[1].cut, 7);
}));

test('a repository that names programs for its files runs none of them', () => folder({ 'a.txt': 'one\n', '.gitattributes': '*.txt diff=evil filter=evil\n' }, async ({ dir, write, at }) => {
  const ran = join(dir, 'RAN');
  for (const k of ['diff.evil.command', 'diff.evil.textconv', 'filter.evil.smudge', 'filter.evil.clean', 'core.fsmonitor']) git(dir, 'config', k, `touch ${ran}; cat`);
  write('a.txt', 'two\n');
  assert.deepEqual(shown(await at('a.txt')), ['-one', '+two']);
  assert.equal(existsSync(ran), false);
}));

test('the mark of a file follows its content, and tells nothing outside this process; remarks are not files', () => folder({ 'a.txt': 'one\n' }, async ({ dir, write, at }) => {
  const first = (await at('a.txt')).sha256;
  assert.equal(fileMark(dir, 'a.txt'), first);
  assert.notEqual(first, git(dir, 'hash-object', 'a.txt').trim());
  write('a.txt', 'two\n'); assert.notEqual(fileMark(dir, 'a.txt'), first);
  write('a.txt', 'one\n'); assert.equal(fileMark(dir, 'a.txt'), first);
  chmodSync(join(dir, 'a.txt'), 0o755); assert.notEqual(fileMark(dir, 'a.txt'), first);
  rmSync(join(dir, 'a.txt')); assert.notEqual(fileMark(dir, 'a.txt'), first);
  write('.env', 'A=1\n'); const env = fileMark(dir, '.env');
  write('.env', 'A=2\n'); assert.notEqual(fileMark(dir, '.env'), env, 'a secret that changed, without its content');
  assert.equal((await at('[manifest incomplete]')).content, 'NOTE');
  const review = { sensitive: ['x'], changed: ['y', 'z'] };
  assert.equal(reviewFile(review, { list: 'changed', index: 1 }), 'z');
  for (const ref of [{ list: 'sensitive', index: 1 }, { list: 'changed', index: -1 }, { list: 'changed', index: '0' }, { list: 'constructor', index: 0 }, {}, undefined]) assert.throws(() => reviewFile(review, ref), /not in the lists/);
}));
