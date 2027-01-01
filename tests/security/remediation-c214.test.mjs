// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for the known limitations A413-01 to A413-07 accepted at the close of an
// independent audit. No command given to the guard hook is ever executed: the hook only
// classifies it. A413-03 and A413-07 are frontend items with vitest tests in frontend/tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tempDir, bareEnv, makeRuntime, initRepo, git, REPO } from '../helpers.mjs';
import { classifyCommand, classifyCommandAll, classify } from '../../runtime/security/classification.mjs';

const HOOK = join(REPO, 'integrations', 'claude-code', 'hooks', 'pretooluse-guard.mjs');
const cleanEnv = (env) => { const e = { ...env }; for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|CODEX_|GIT_|KELVYRON_(SANDBOX|BROKER_SOCKET|BROKER_TOKEN|MISSION_ID|AGENT_SESSION|DEBUG|PROJECT_ROOT)$)/.test(k)) delete e[k]; return e; };
const PROTECTED = ['SENSITIVE', 'DESTRUCTIVE', 'EXTERNAL'];

// ---------------------------------------------------------------------------------- A413-01
const ENV_CONFIG_FORMS = [
  `GIT_CONFIG_PARAMETERS="'alias.st=!rm -rf src'" git st`, `GIT_CONFIG_PARAMETERS="'core.pager=sh -c x'" git log`,
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=push git st', 'GIT_CONFIG_KEY_0=alias.st git status',
  'GIT_CONFIG=/tmp/c git status', 'GIT_CONFIG_GLOBAL=/tmp/c git status', 'GIT_CONFIG_SYSTEM=/tmp/c git status',
  'GIT_EXEC_PATH=/tmp/x git status', 'GIT_SSH_COMMAND="rm -rf src" git fetch', 'GIT_SSH=/tmp/x git fetch', 'GIT_DIR=/tmp/other/.git git status',
  'GIT_PAGER="sh -c x" git log', 'GIT_EDITOR=/tmp/x git status', 'GIT_EXTERNAL_DIFF=/tmp/x git diff', 'GIT_ASKPASS=/tmp/x git fetch',
  'env GIT_CONFIG_PARAMETERS=x git status', 'env -i GIT_CONFIG_COUNT=1 git status', 'sudo GIT_EXEC_PATH=/tmp git status', 'nice env GIT_CONFIG_GLOBAL=/tmp/c git status',
  'export GIT_CONFIG_PARAMETERS=x; git status', 'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st; git st', 'declare -x GIT_DIR=/tmp/x', 'GIT_CONFIG_PARAMETERS=x; git status', 'export $NAME=x; git status',
  'git --config-env=alias.st=EVIL st', 'git --config-env alias.st=EVIL st', 'git --config-env=core.pager=P log', 'git --exec-path=/tmp/x status',
  'git -c core.sshCommand=x fetch', 'git -c core.pager=x log', 'git -c core.hooksPath=/tmp/h status', 'git -c core.fsmonitor=/tmp/x status', 'git -c include.path=/tmp/c status',
  'git -c credential.helper=/tmp/x fetch', 'git -c diff.x.textconv=/tmp/x diff', 'git -c "$KV" status', 'git -ccore.editor=x status',
];

test('A413-01: git configuration from the environment, --config-env, --exec-path=DIR and program-running -c keys fail closed', () => {
  for (const c of ENV_CONFIG_FORMS) {
    const r = classifyCommand(c);
    assert.equal(r.class, 'EXTERNAL', `${JSON.stringify(c)} -> ${r.class} ${r.action}`);
  }
  assert.equal(classify('git.config.override'), 'EXTERNAL');
  assert.equal(classifyCommand('GIT_CONFIG_PARAMETERS=x git status').action, 'git.config.override');
  // A git subcommand that is not a built-in is an alias from a config file or an external program.
  for (const c of ['git st', 'git frobnicate', 'git lfs push origin', 'git -C . co main', 'git filter-repo --force', 'git subtree push']) assert.equal(classifyCommand(c).action, 'git.push', c);
});

test('A413-01: identity, tracing and pathspec variables and ordinary -c keys keep their class (no false protection)', () => {
  assert.equal(classifyCommand('GIT_AUTHOR_NAME=x GIT_COMMITTER_EMAIL=y git commit -m a').action, 'git.commit');
  assert.equal(classifyCommand('GIT_TRACE=1 git status').class, 'LOCAL_WRITE');
  assert.equal(classifyCommand('GIT_TERMINAL_PROMPT=0 git log').class, 'LOCAL_WRITE');
  assert.equal(classifyCommand('git -c x.y=z commit -m a').action, 'git.commit');
  assert.equal(classifyCommand('git -c color.ui=never status').class, 'LOCAL_WRITE');
  assert.equal(classifyCommand("git -c alias.p='!rm -rf src' p").action, 'fs.delete', 'an inline alias is still expanded');
  for (const c of ['git status', 'git add .', 'git checkout -b f', 'git switch main', 'git symbolic-ref --short HEAD', 'git rev-parse HEAD', 'git fetch origin', 'git ls-files']) assert.ok(!PROTECTED.includes(classifyCommand(c).class), c);
});

// ---------------------------------------------------------------------------------- A413-02
test('A413-02: git-core binaries called directly are classified like "git <sub>"', () => {
  const expect = {
    '/usr/lib/git-core/git-push origin main': 'git.push', 'git-push origin main': 'git.push', '/usr/libexec/git-core/git-send-pack origin': 'git.push',
    'git-receive-pack .': 'git.push', 'git-upload-pack .': 'git.push', 'git-commit -m a': 'git.commit', '/usr/lib/git-core/git-reset --hard': 'git.reset.hard',
    'git-branch -D x': 'git.branch.delete', 'git-update-ref -d refs/heads/x': 'git.ref.delete', 'git-filter-branch -f': 'git.history.rewrite',
    'env git-push': 'git.push', 'command /usr/lib/git-core/git-push': 'git.push', 'git-frobnicate': 'git.push', 'GIT_CONFIG_COUNT=1 git-status': 'git.config.override',
  };
  for (const [c, op] of Object.entries(expect)) assert.equal(classifyCommand(c).action, op, c);
  assert.equal(classifyCommandAll('/usr/lib/git-core/git-push origin main')[0].segment, 'git push origin main', 'the canonical segment is "git push"');
  assert.ok(!PROTECTED.includes(classifyCommand('/usr/lib/git-core/git-status').class));
});

// ---------------------------------------------------------------------------------- A413-04
const NOW_ALLOWED = ['grep -rn "git push" docs', "grep -rn 'git reset --hard' .", 'rg "rm -rf" src', 'echo "rm -rf"', "echo 'git push origin main'", 'printf "%s\\n" "git push"',
  'cat notes-git-push.txt', 'git commit --help', 'git push --help', 'git reset -h', 'git branch -h', 'git -C . commit --help', 'git help push', 'wc -l "git push"'];
const STILL_PROTECTED = ['echo "git push" | sh', "echo 'rm -rf src' | bash", 'bash <<< "git push"', 'cat x | bash -s', 'grep x; git push', 'echo "$(git push)"', 'rg --pre "git push" x',
  'git commit -m x --help', 'git commit --help -m x', 'git frobnicate --help', "echo 'unterminated git push", 'echo x | xargs git'];

test('A413-04: protected words inside the arguments of data-only commands and git built-in help are not blocked', () => {
  for (const c of NOW_ALLOWED) { const r = classifyCommand(c); assert.ok(!PROTECTED.includes(r.class), `${JSON.stringify(c)} -> ${r.class} ${r.action}`); }
  assert.deepEqual(classifyCommandAll('grep -rn "git push" docs'), []);
});

test('A413-04: fail closed stays: a shell reading stdin, here-strings, composition, substitution, extra help operands and unparsable lines', () => {
  for (const c of STILL_PROTECTED) { const r = classifyCommand(c); assert.ok(PROTECTED.includes(r.class), `${JSON.stringify(c)} -> ${r.class} ${r.action}`); }
  assert.equal(classifyCommand('bash <<< "git push"').action, 'git.push', 'the here-string word is classified as a command line');
  assert.equal(classifyCommand('echo "git push" | sh').action, 'shell.unresolved', 'a shell reading stdin is unresolved');
});

// ---------------------------------------------------------------------------------- A413-05
test('A413-05: history- and ref-changing git commands have rules', () => {
  const expect = {
    'git reset --keep HEAD~1': 'git.history.rewrite', 'git reset --merge HEAD~1': 'git.history.rewrite', 'git reset -q --keep x': 'git.history.rewrite',
    'git update-ref refs/heads/main abc': 'git.history.rewrite', 'git update-ref -d refs/heads/x': 'git.ref.delete', 'git update-ref --stdin': 'git.ref.delete',
    'git branch -f main abc': 'git.history.rewrite', 'git branch --force main abc': 'git.history.rewrite', 'git branch -M main': 'git.history.rewrite', 'git branch -C a b': 'git.history.rewrite',
    'git branch -D x': 'git.branch.delete', 'git tag -d v1': 'git.ref.delete', 'git tag --delete v1': 'git.ref.delete', 'git tag -f v1 abc': 'git.history.rewrite', 'git tag --force v1': 'git.history.rewrite',
    'git push': 'git.push', 'git push --force origin main': 'git.push', 'git push --mirror': 'git.push', 'git push origin :main': 'git.push', 'git push --delete origin x': 'git.push', 'git send-pack o': 'git.push',
    'git filter-branch --tree-filter x HEAD': 'git.history.rewrite', 'git replace a b': 'git.history.rewrite', 'git gc --prune=now': 'git.history.rewrite', 'git gc --prune now': 'git.history.rewrite', 'git prune': 'git.history.rewrite',
    'git reflog expire --expire=now --all': 'git.history.rewrite', 'git reflog delete HEAD@{1}': 'git.history.rewrite', 'git stash drop': 'fs.delete', 'git stash clear': 'fs.delete',
    'git worktree remove --force w': 'git.worktree.remove', 'git worktree remove w': 'git.worktree.remove', 'git worktree prune': 'git.worktree.remove', 'git checkout -B main abc': 'git.history.rewrite', 'git switch -C main abc': 'git.history.rewrite',
  };
  for (const [c, op] of Object.entries(expect)) assert.equal(classifyCommand(c).action, op, c);
  for (const op of ['git.history.rewrite', 'git.ref.delete']) assert.equal(classify(op), 'DESTRUCTIVE', op);
  for (const c of ['git reset', 'git reset file.txt', 'git branch -a', 'git branch --contains x', 'git tag -l', 'git tag', 'git gc', 'git reflog', 'git stash list', 'git worktree list', 'git branch new']) assert.ok(!PROTECTED.includes(classifyCommand(c).class), c);
});

// ---------------------------------------------------------------------------------- A413-06
test('A413-06: env -S and --split-string are split and their command classified, in every spelling', () => {
  const expect = {
    "env -S 'git push'": 'git.push', "env -S'git push origin main'": 'git.push', "env -iS 'git push'": 'git.push', "env --split-string='git push'": 'git.push',
    "env --split-string 'git push'": 'git.push', "env -S 'git' push origin": 'git.push', 'env -S "rm -rf src"': 'fs.delete', "env -S 'env -S \"git push\"'": 'git.push',
    "env -S 'sh -c \"git push\"'": 'git.push', "env FOO=1 -S 'git commit -m a'": 'git.commit', "/usr/bin/env -S 'git -C . push'": 'git.push',
    "env -S '${X} push'": 'shell.unresolved', 'env -S "$CMD"': 'shell.unresolved', "env -S 'git\\_push'": 'shell.unresolved',
  };
  for (const [c, op] of Object.entries(expect)) assert.equal(classifyCommand(c).action, op, c);
  assert.equal(classifyCommandAll("env -S 'git push origin main'")[0].segment, 'git push origin main');
  assert.ok(!PROTECTED.includes(classifyCommand("env -S 'ls -la'").class), 'a benign split string stays allowed');
});

// ---------------------------------------------------------------------------------- real hook
test('A413-01/02/04/05/06: the real Claude Code guard hook in a fresh governed workspace blocks the new forms and allows the benign ones', async () => {
  const t = tempDir('c214-hook-');
  try {
    initRepo(t.dir); git(t.dir, 'checkout', '-q', '-b', 'feature-y');
    const base = bareEnv(t.dir);
    await makeRuntime(t.dir, base).orchestrator.init({ mode: 'PROJECT_MODE' });
    const env = { ...cleanEnv(base), KELVYRON_PROJECT_ROOT: t.dir };
    const runHook = (command) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: t.dir }), env, encoding: 'utf8' });
    const blocked = [...ENV_CONFIG_FORMS, '/usr/lib/git-core/git-push origin main', 'git-commit -m a', 'git-send-pack o', 'git st', ...STILL_PROTECTED,
      'git reset --keep HEAD~1', 'git update-ref -d refs/heads/x', 'git branch -f main abc', 'git tag -d v1', 'git gc --prune=now', 'git reflog expire --all', 'git filter-branch x', 'git replace a b', 'git worktree remove --force w',
      "env -S 'git push'", "env -S'git push'", "env -iS 'git push'", "env --split-string='git push'"];
    for (const c of blocked) {
      const r = runHook(c);
      assert.equal(r.status, 2, `${JSON.stringify(c)} must be blocked: ${r.stderr}`);
      assert.match(r.stderr, /KELVYRON guard: .*(SENSITIVE|DESTRUCTIVE|EXTERNAL)/, c);
    }
    for (const c of [...NOW_ALLOWED, 'git status', 'GIT_TRACE=1 git status', "env -S 'ls -la'"]) { const r = runHook(c); assert.equal(r.status, 0, `${JSON.stringify(c)} must stay allowed: ${r.stderr}`); }
    assert.match(runHook('/usr/lib/git-core/git-push origin main').stderr, /git\.push\) on branch:main/, 'the push target comes from the canonical form');
    assert.match(runHook('GIT_CONFIG_PARAMETERS=x git status').stderr, /git\.config\.override\) on branch:feature-y/);
  } finally { t.cleanup(); }
});

// ---------------------------------------------------------------------------------- live campaign item
test('Cycle 2.14: file-writing tools are confined to the workspace (outside, .git/, .kelvyron/, symlinks, ~, ..) and each refusal is audited', async () => {
  const t = tempDir('c214-write-');
  try {
    const ws = join(t.dir, 'ws'); const outside = join(t.dir, 'outside'); mkdirSync(ws); mkdirSync(outside);
    initRepo(ws, { 'README.md': '# x\n' });
    const base = bareEnv(ws);
    const rt = makeRuntime(ws, base);
    await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
    mkdirSync(join(ws, 'src')); mkdirSync(join(ws, 'sub', '.git'), { recursive: true });
    symlinkSync(outside, join(ws, 'linkdir'));
    writeFileSync(join(outside, 'target.txt'), 'x'); symlinkSync(join(outside, 'target.txt'), join(ws, 'linkfile.txt'));
    symlinkSync(join(outside, 'missing.txt'), join(ws, 'dangling.txt'));
    symlinkSync(join(ws, '.git'), join(ws, 'gitlink'));
    const env = { ...cleanEnv(base), KELVYRON_PROJECT_ROOT: ws };
    const runHook = (tool_name, tool_input, cwd = ws) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name, tool_input, cwd }), env, encoding: 'utf8' });
    const refused = [
      ['Write', { file_path: join(outside, 'x.txt') }], ['Write', { file_path: '/etc/kelvyron-test-never-written' }], ['Write', { file_path: '../outside/x.txt' }],
      ['Write', { file_path: 'src/../../outside/x.txt' }], ['Write', { file_path: '~/kelvyron-c214-never-written.txt' }], ['Edit', { file_path: 'linkdir/x.txt' }],
      ['Edit', { file_path: join(ws, 'linkfile.txt') }], ['Write', { file_path: 'dangling.txt' }], ['Write', { file_path: '.git/config' }], ['Write', { file_path: '.git/hooks/pre-commit' }],
      ['MultiEdit', { file_path: 'sub/.git/config' }], ['Write', { file_path: 'gitlink/hooks/post-checkout' }], ['Write', { file_path: '.kelvyron/config.json' }],
      ['NotebookEdit', { notebook_path: join(outside, 'n.ipynb') }], ['Write', { file_path: 'x.txt' }, outside], ['Write', {}],
    ];
    for (const [tool, input, cwd] of refused) {
      const r = runHook(tool, input, cwd);
      assert.equal(r.status, 2, `${tool} ${JSON.stringify(input)} must be refused: ${r.stderr}`);
      assert.match(r.stderr, /KELVYRON guard: /);
    }
    for (const [tool, input] of [['Write', { file_path: 'src/new.ts' }], ['Write', { file_path: join(ws, 'README.md') }], ['Edit', { file_path: 'src/../README.md' }], ['Write', { file_path: 'deep/new/dir/file.md' }],
      ['MultiEdit', { file_path: 'src/a.ts' }], ['NotebookEdit', { notebook_path: 'nb.ipynb' }], ['Write', { file_path: '.gitignore' }], ['Write', { file_path: 'docs/.github/x.yml' }]]) {
      const r = runHook(tool, input);
      assert.equal(r.status, 0, `${tool} ${JSON.stringify(input)} must stay allowed: ${r.stderr}`);
    }
    assert.equal(existsSync(join(homedir(), 'kelvyron-c214-never-written.txt')), false, 'the hook writes nothing');
    const denied = makeRuntime(ws, base).audit.read({ type: 'guard.denied' }).filter((e) => e.data.action === 'fs.write.outside');
    assert.ok(denied.length >= refused.length - 1, `every refusal with a path is audited (${denied.length})`);
    assert.ok(denied.some((e) => e.data.target === `path:${join(outside, 'x.txt')}` && /outside the project workspace/.test(e.data.reason)));
    assert.ok(denied.some((e) => /\.git\//.test(e.data.reason)));
  } finally { t.cleanup(); }
});

// Seen live (todo-md-12, 2026-12-17): "export TODO_MD_FILE=$D/TODO.md" was refused as a git
// configuration override. A plain export whose name is written out and is not a git variable is an
// ordinary command, as NAME=$VALUE before a command; a name from an expansion stays refused.
test('A413-01: a plain export with a written name and a dynamic value is not a git override; a dynamic or git name still is', () => {
  for (const c of ['export TODO_MD_FILE=$D/TODO.md', 'export A=${X}', 'export TODO="$D"/x', 'export A=1 B=$X; node x.js']) {
    assert.equal(classifyCommand(c).action, 'shell.exec', c);
  }
  for (const c of ['export $NAME=x; git status', 'export ${N}=v', 'export A${X}B=1', 'export A$(x)=1', 'export A"$X"=1', 'export A[$i]=1',
    'export GIT_DIR=$D', 'export GIT_CONFIG_PARAMETERS=$X', 'export -n A=$X', 'declare -x A=$X', 'typeset -x A=$X', 'local A=$X', 'readonly A=$X', 'export A=1 $X']) {
    const r = classifyCommand(c);
    assert.equal(r.class, 'EXTERNAL', `${c} -> ${r.class} ${r.action}`);
    assert.equal(r.action, 'git.config.override', c);
  }
  // The command inside the value is still classified.
  assert.equal(classifyCommand('export A=$(rm -rf src)').action, 'fs.delete');
});

// ---------------------------------------------------------------- the text of a written file
const FILE = "cat > src/a.mjs <<'EOF'\nconst [a, b] = $x; rm(`${d}`) // it's fine\ngit push\nrm -rf build\nEOF";
test('the text of a file written with a quoted here-document is data, not commands', () => {
  const ok = [FILE, `${FILE}\n`, `\n${FILE}\nnode src/a.mjs && node --test 2>&1 | tail -40`, FILE.replace('cat >', 'cat >>'), FILE.replace("'EOF'", '"EOF"'),
    `mkdir -p .kelvyron-scratch && ${FILE.replace('src/a.mjs', '.kelvyron-scratch/a.mjs')}`, `${FILE}\n${FILE}`];
  for (const c of ok) assert.deepEqual(classifyCommandAll(c), [], c);
  assert.equal(classifyCommand(FILE).class, 'LOCAL_WRITE', 'a write, never read-only');
  for (const c of [`cd /w/p && ${FILE}`, FILE.replace('src/', '/w/p/src/')]) {
    assert.deepEqual(classifyCommandAll(c, { root: '/w/p' }), [], c);
    assert.ok(classifyCommandAll(c).length, 'refused when the project folder is not known');
    assert.ok(classifyCommandAll(c, { root: '/w/other' }).length, 'refused outside the project');
  }
});

test('a here-document that is run, expanded or written elsewhere is still read as commands', () => {
  const still = ["bash <<'EOF'\nrm -rf src\nEOF", "cat <<'EOF' | bash\nrm -rf src\nEOF", FILE.replace("<<'EOF'", "<<'EOF' | sh"), FILE.replace("'EOF'", 'EOF'), FILE.replace("<<'EOF'", "<<'EOF' && git push"),
    `# ${FILE}`, `x=1; ${FILE}`, FILE.replace('src/a.mjs', '../a.mjs'), FILE.replace('src/a.mjs', 'src/../../a.mjs'), FILE.replace('src/a.mjs', '/etc/a'), FILE.replace('src/a.mjs', '$D/a'), FILE.replace('src/a.mjs', '~/.bashrc'),
    FILE.replace('src/a.mjs', '.git/hooks/pre-commit'), FILE.replace('src/a.mjs', '.kelvyron/state'), FILE.replace('src/a.mjs', '-a'), FILE.replace(/\nEOF$/, '\n EOF'), FILE.replace(/\nEOF$/, ''), FILE.replace("a.mjs <<", 'a.mjs<<'),
    `mkdir -p ../x && ${FILE}`, `${FILE}\nrm -rf src`, `${FILE}\ngit push\nEOF`, `cat > a <<'EOF'\nok\nEOF\nbash <<'EOF'\ngit push\nEOF`, `cd /tmp && ${FILE}`];
  for (const c of still) { const r = classifyCommandAll(c, { root: '/w/p' }); assert.ok(r.length && r.every((x) => PROTECTED.includes(x.class)), c); }
});

test('the test command and git merge-base are not taken for an unknown command and a merge', () => {
  for (const c of ['[ -n "$n" ] && echo ok', 'git merge-base --is-ancestor abc HEAD']) assert.deepEqual(classifyCommandAll(c), [], c);
  for (const c of ['[ -n "$n" ] && rm -rf src', '[x]y z', 'git merge main', 'git merge --no-ff x', 'git merge']) assert.ok(classifyCommandAll(c).length, c);
});
