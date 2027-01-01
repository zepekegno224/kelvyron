// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Execution security classes and the operation catalog. Unknown operations default to SENSITIVE.
export const CLASSES = Object.freeze({
  READ_ONLY: 'READ_ONLY', LOCAL_WRITE: 'LOCAL_WRITE', SENSITIVE: 'SENSITIVE', DESTRUCTIVE: 'DESTRUCTIVE', EXTERNAL: 'EXTERNAL',
});
export const REQUIRES_APPROVAL = new Set([CLASSES.SENSITIVE, CLASSES.DESTRUCTIVE, CLASSES.EXTERNAL]);

const { READ_ONLY, LOCAL_WRITE, SENSITIVE, DESTRUCTIVE, EXTERNAL } = CLASSES;

export const OPERATIONS = Object.freeze({
  'fs.read': READ_ONLY, 'discovery.scan': READ_ONLY, 'state.read': READ_ONLY, 'report.generate': READ_ONLY,
  'git.status': READ_ONLY, 'git.diff': READ_ONLY, 'git.log': READ_ONLY, 'git.branch.list': READ_ONLY,
  'provider.check': READ_ONLY, 'config.read': READ_ONLY,
  'state.write': LOCAL_WRITE, 'fs.write': LOCAL_WRITE, 'task.create': LOCAL_WRITE, 'task.update': LOCAL_WRITE,
  'workflow.start': LOCAL_WRITE, 'deliverable.write': LOCAL_WRITE, 'config.write': LOCAL_WRITE,
  'ai.invoke.local': LOCAL_WRITE, 'git.worktree.add': LOCAL_WRITE, 'git.branch.create': LOCAL_WRITE,
  'ai.invoke.remote': EXTERNAL,
  'agent.execute': SENSITIVE,
  'git.commit': SENSITIVE, 'git.merge': SENSITIVE, 'git.rebase': SENSITIVE, 'git.cherry-pick': SENSITIVE,
  'git.push': EXTERNAL, 'git.worktree.remove': DESTRUCTIVE, 'git.reset.hard': DESTRUCTIVE, 'git.branch.delete': DESTRUCTIVE,
  'fs.delete': DESTRUCTIVE, 'fs.overwrite.config': DESTRUCTIVE,
  'db.migrate': SENSITIVE, 'db.seed': DESTRUCTIVE, 'db.purge': DESTRUCTIVE, 'db.import': DESTRUCTIVE, 'db.reset': DESTRUCTIVE, 'db.destructive': DESTRUCTIVE,
  'deploy': EXTERNAL, 'production.activate': EXTERNAL, 'shell.unresolved': DESTRUCTIVE,
  'service.restart': SENSITIVE, 'service.stop': SENSITIVE, 'container.restart': SENSITIVE, 'container.stop': SENSITIVE, 'worker.restart': SENSITIVE,
  'infra.change': EXTERNAL, 'dns.change': EXTERNAL, 'tls.change': EXTERNAL, 'firewall.change': EXTERNAL, 'proxy.change': EXTERNAL,
  'secret.rotate': SENSITIVE, 'external.communicate': EXTERNAL, 'research.web': EXTERNAL, 'purchase': EXTERNAL, 'financial.commit': EXTERNAL,
  'install.apply': SENSITIVE, 'install.uninstall': DESTRUCTIVE, 'migration.apply': SENSITIVE, 'git.hooks.install': SENSITIVE,
  'git.history.rewrite': DESTRUCTIVE, 'git.ref.delete': DESTRUCTIVE, 'git.config.override': EXTERNAL,
  'decision.approve': SENSITIVE, 'run.autonomy': SENSITIVE, 'test.execute': LOCAL_WRITE, 'quality.exception': SENSITIVE, 'agent.scope.override': SENSITIVE, 'git.merge.worktree': SENSITIVE,
});

export function classify(action) {
  if (typeof action !== 'string' || !action) return SENSITIVE;
  return OPERATIONS[action] ?? SENSITIVE;
}
export const requiresApproval = (action) => REQUIRES_APPROVAL.has(classify(action));

// Map a shell command to an operation, used by agent hooks to classify what an Agent tries to run.
const COMMAND_RULES = [
  [/\bgit\s+push\b/, 'git.push'], [/\bgit\s+commit\b/, 'git.commit'], [/\bgit\s+merge\b(?!-base\b)/, 'git.merge'],
  [/\bgit\s+rebase\b/, 'git.rebase'], [/\bgit\s+cherry-pick\b/, 'git.cherry-pick'], [/\bgit\s+reset\s+--hard\b/, 'git.reset.hard'],
  [/\bgit\s+branch\s+-[dD]\b/, 'git.branch.delete'], [/\bgit\s+worktree\s+remove\b/, 'git.worktree.remove'],
  [/\bgit\s+(clean\s+-[a-z]*f|checkout\s+--\s|restore\s)/, 'fs.delete'],
  [/(^|[;&|]\s*)(sudo\s+)?rm\s/, 'fs.delete'], [/\b(shred|unlink)\s/, 'fs.delete'],
  [/\b(doctrine:migrations:migrate|migrate\b|prisma\s+migrate|knex\s+migrate|alembic\s+upgrade|rails\s+db:migrate)/, 'db.migrate'],
  [/\b(db:seed|fixtures:load|seed\b)/, 'db.seed'], [/\b(DROP\s+(TABLE|DATABASE)|TRUNCATE\s|db:drop|database:drop|db:reset)/i, 'db.destructive'],
  [/\b(systemctl|service)\s+(restart|reload)\b/, 'service.restart'], [/\b(systemctl|service)\s+stop\b/, 'service.stop'],
  [/\bdocker(\s+compose|-compose)?\s+(restart)\b/, 'container.restart'], [/\bdocker(\s+compose|-compose)?\s+(stop|down|kill|rm)\b/, 'container.stop'],
  [/\b(kubectl\s+(apply|delete|rollout)|terraform\s+(apply|destroy)|pulumi\s+up|helm\s+(install|upgrade|uninstall))\b/, 'infra.change'],
  [/\b(vercel|netlify|fly\s+deploy|heroku|gcloud\s+.*deploy|aws\s+.*deploy|npm\s+publish|cap\s+deploy)\b/, 'deploy'],
  [/\b(curl|wget|http)\b.*\s-(X\s*(POST|PUT|DELETE|PATCH)|d\s|-data)/i, 'external.communicate'],
  // The CLI as installed (kelvyron) or run directly (node .../cli/index.mjs).
  [/\b(kelvyron|node\s+\S*cli\/index\.mjs)\s+approval\s+(grant|approve)\b/, 'decision.approve'],
];
// Read-only means read-only for every subcommand listed ("kelvyron task ..." used to
// cover task create, task due, mission continue and other writes). A command line that chains,
// pipes, redirects or substitutes is never read-only: "ls && touch x" is a write.
const READ_ONLY_COMMANDS = /^\s*(ls|cat|head|tail|pwd|echo|grep|rg|find|wc|git\s+(status|diff|log|show|branch(\s+(-a|-r|-v|-vv|--list|--show-current|--all))*(?=\s*$)|rev-parse|remote\s+-v|worktree\s+list)|node\s+--version|npm\s+ls|kelvyron\s+(status|discover|inspect|doctor|usage|active|storage\s+status|delegation\s+status|git\s+status|(task|agent|provider|workflow|mission|deliverable|knowledge|research)\s+(list|show|runs)|approval\s+list|audit\s+(tail|verify)))(\s|$)/;
const SHELL_COMPOSITION = /[;&|`<>\n]|\$\(/;
// Options of otherwise read-only tools that write a file or run a program (audit A410-06):
// git diff/log/show --output=FILE, rg --pre CMD. npm test is not read-only: it runs project scripts.
// A411-06: rg --pre-glob, --hostname-bin (runs a program) and --hyperlink-format,
// git --ext-diff and --textconv (run configured programs) are writes too. Quotes and backslashes are
// removed before the check, so a quoted option ("--output=x", '--output=x', \--output) is still seen.
// A command with shell expansion ($VAR, $'...') cannot be read this way: it is never READ_ONLY.
const WRITING_OPTIONS = /\s--(output|pre|pre-glob|hostname-bin|hyperlink-format|ext-diff|textconv)(=|\s|$)/;
const unquote = (c) => String(c).replace(/["'\\]/g, '');
const FIND_WRITES = /^\s*find\b.*\s-(delete|exec|execdir|ok|okdir|fprint\w*|fls)\b/;

// ----------------------------------------------------------------------------------------------
// A412-02: the protected rules used to match the raw text, so "git" push,
// git -C . push, git -c a=b commit, /bin/rm -rf and command rm -rf fell through to LOCAL_WRITE.
// Every command is now parsed the way a POSIX shell splits it before ANY rule is applied:
//   - composition (; & && | || newline, subshells, $(...) and `...`) splits it into segments, and
//     the contents of a command substitution are segments of their own;
//   - quotes, backslash escapes and $'...' (ANSI-C) quoting are resolved;
//   - environment assignments, shell keywords (if, then, do, !, {...) and wrappers (command, builtin,
//     exec, env, nice, nohup, time, sudo, doas, xargs, timeout, stdbuf, setsid, ionice, chroot,
//     watch, eval, sh/bash/zsh/dash/ksh -c) are removed or unwrapped;
//   - a path to a binary (/bin/rm, /usr/bin/git, ./git) is reduced to its name;
//   - git global options (-C, -c, --git-dir, --work-tree, --namespace, -P, --no-pager,
//     --exec-path...) before the subcommand are skipped; an alias defined with -c is expanded;
//   - find -delete is a delete, and the command run by find -exec/-execdir/-ok/-okdir or xargs
//     is classified itself.
// Each segment is classified and the most severe class wins. Fail closed: when the command word
// (or a git subcommand) comes from an expansion ($VAR, $(...), a glob) or the line cannot be
// parsed (unterminated quote, unbalanced substitution), the segment is classified as
// shell.unresolved (DESTRUCTIVE), or as git.push for git with an unknown subcommand. An unknown
// wrapper option that might take an argument is read both ways and the more severe reading wins.
// A git alias stored in a config file is reached only through a non built-in
// subcommand, which is read as a push; git configuration from the environment fails closed.
// The text of a file written by "cat > path <<'EOF'" is data, not commands: see withoutFileText.
// Known limit: a script file or an interpreter (node -e, python -c) can still run anything; inside a
// managed mission the sandbox is the boundary.

const RANK = { READ_ONLY: 0, LOCAL_WRITE: 1, SENSITIVE: 2, DESTRUCTIVE: 3, EXTERNAL: 4 };
const rankOf = (r) => (r.action === 'decision.approve' ? 9 : RANK[r.class] ?? 2);

function decodeAnsiC(body) {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c.|.)/gs, (m, e) => {
    const map = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
    if (e[0] === 'x' || e[0] === 'u' || e[0] === 'U') { const cp = parseInt(e.slice(1), 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8) & 0xff);
    if (e[0] === 'c') return String.fromCharCode(e.charCodeAt(1) & 0x1f);
    return map[e] ?? m;
  });
}

// Finds the end of a $( ... ) or `...` substitution starting at i (the index after the opener).
function substitutionEnd(s, i, closer) {
  let depth = 1; let q = null;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === '\\') { j++; continue; }
    if (closer === '`') { if (c === '`') return j; continue; }
    if (q === '"') { if (c === '"') q = null; else if (c === '$' && s[j + 1] === '(') { depth++; j++; } continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '$' && s[j + 1] === '(') { depth++; j++; continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return -1;
}

/** Splits a shell command line into segments of words: [{ text, dyn }] where dyn marks an expansion or glob. */
export function shellSegments(src, depth = 0) {
  const s = String(src); const segs = []; let seg = []; let tok = null; let dropNext = false; let error = false;
  const extra = []; let hereWord = false;
  const startTok = () => { if (!tok) tok = { text: '', dyn: false }; };
  const endTok = () => { if (tok) { if (dropNext) { dropNext = false; if (hereWord) { hereWord = false; subst(tok.text); } } else seg.push(tok); } tok = null; };
  const endSeg = () => { endTok(); if (seg.length) segs.push(seg); seg = []; };
  const subst = (inner) => { if (depth > 8) { error = true; return; } const r = shellSegments(inner, depth + 1); extra.push(...r.segments); if (r.error) error = true; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { if (s[i + 1] === '\n') { i++; continue; } startTok(); if (i + 1 < s.length) tok.text += s[++i]; continue; }
    if (c === "'") { const j = s.indexOf("'", i + 1); if (j < 0) { error = true; break; } startTok(); tok.text += s.slice(i + 1, j); i = j; continue; }
    if (c === '$' && s[i + 1] === "'") { let j = i + 2; while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1; if (j >= s.length) { error = true; break; } startTok(); tok.text += decodeAnsiC(s.slice(i + 2, j)); i = j; continue; }
    if (c === '"' || (c === '$' && s[i + 1] === '"')) {
      if (c === '$') i++;
      startTok(); let j = i + 1; let closed = false;
      for (; j < s.length; j++) {
        const d = s[j];
        if (d === '"') { closed = true; break; }
        if (d === '\\') { const n = s[j + 1]; if ('$`"\\'.includes(n)) { tok.text += n; j++; } else if (n === '\n') j++; else tok.text += d; continue; }
        if (d === '`') { const e = substitutionEnd(s, j + 1, '`'); if (e < 0) { error = true; break; } subst(s.slice(j + 1, e)); tok.dyn = true; tok.text += '$'; j = e; continue; }
        if (d === '$' && s[j + 1] === '(') { const e = substitutionEnd(s, j + 2, ')'); if (e < 0) { error = true; break; } subst(s.slice(j + 2, e)); tok.dyn = true; tok.text += '$'; j = e; continue; }
        if (d === '$' && /[A-Za-z_{0-9@*#?!$-]/.test(s[j + 1] ?? '')) tok.dyn = true;
        tok.text += d;
      }
      if (!closed) { error = true; break; }
      i = j; continue;
    }
    if (c === '`') { const e = substitutionEnd(s, i + 1, '`'); if (e < 0) { error = true; break; } subst(s.slice(i + 1, e)); startTok(); tok.dyn = true; tok.text += '$'; i = e; continue; }
    if (c === '$' && s[i + 1] === '(') { const e = substitutionEnd(s, i + 2, ')'); if (e < 0) { error = true; break; } subst(s.slice(i + 2, e)); startTok(); tok.dyn = true; tok.text += '$'; i = e; continue; }
    if (c === '$' && /[A-Za-z_{0-9@*#?!$-]/.test(s[i + 1] ?? '')) { startTok(); tok.dyn = true; tok.text += c; continue; }
    if (c === '<' || c === '>') {
      if (tok && /^\d+$/.test(tok.text) && !tok.dyn) tok = null; else endTok();
      if (s[i + 1] === '(') { const e = substitutionEnd(s, i + 2, ')'); if (e < 0) { error = true; break; } subst(s.slice(i + 2, e)); i = e; continue; }
      const op0 = i; while ('<>&|-'.includes(s[i + 1] ?? 'x') && s[i + 1] !== undefined) i++;
      // The word of a here-string (<<<) is fed to the command as input; it is classified as
      // a command line of its own (bash <<< "git push"), since the raw-text fallback no longer runs.
      hereWord = s.slice(op0, i + 1) === '<<<';
      dropNext = true; continue;
    }
    if (';&|\n()'.includes(c)) { dropNext = false; endSeg(); continue; }
    if (c === ' ' || c === '\t' || c === '\r') { endTok(); continue; }
    if (c === '#' && !tok) { const j = s.indexOf('\n', i); i = j < 0 ? s.length : j - 1; continue; }
    startTok(); if ('*?['.includes(c)) tok.dyn = true; tok.text += c;
  }
  endSeg();
  return { segments: [...segs, ...extra], error };
}

// The text of a file written at the start of a command line ("cat > path <<'EOF'", then the lines up to
// EOF) is data: the shell neither runs nor expands it. Read as commands, ordinary JavaScript was refused as
// shell.unresolved, so an agent lost its first edit (seen live in most trials). Only one strict shape is
// recognized, so that no shell could read the line another way: a quoted delimiter; "cat", first on the line
// (or after "cd <the project>" and one "mkdir -p path"), writing one path of plain characters inside the
// project (relative, or under `root` when the caller knows it) that stays out of .git and .kelvyron;
// nothing after the delimiter on that line; a closing line that is exactly the delimiter. An agent can
// write the same file with its file tools. Any other use of << is parsed as before (fail closed): a shell
// or an interpreter that reads the text, an unquoted delimiter (the shell expands it), a pipe, another
// directory. The commands before and after the text are always classified.
const FILE_TEXT = /^[ \t]*((?:cd ([\w./-]+) ?(?:&&|;|\n) ?)?(?:mkdir -p ([\w./-]+) ?(?:&&|;) ?)?cat ?>>? ?([\w./-]+)) +<<(['"])([A-Za-z_]\w*)\5[ \t]*\n/;
const insideRoot = (p, root) => (root && p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p);
const plainPath = (p) => !/^[-/]/.test(p) && !p.split('/').some((x) => ['..', '.git', '.kelvyron'].includes(x.toLowerCase()));

/** A command line without the text of the files it writes first (see FILE_TEXT); unchanged otherwise. */
export function withoutFileText(command, { root = null } = {}) {
  let rest = String(command ?? '').replace(/^\n+/, ''); const kept = [];
  for (let m; (m = FILE_TEXT.exec(rest));) {
    const [all, write, at, dir, path, , word] = m;
    if ((at !== undefined && at !== root) || !plainPath(insideRoot(path, root)) || (dir !== undefined && !plainPath(insideRoot(dir, root)))) break;
    const lines = rest.slice(all.length).split('\n');
    const end = lines.indexOf(word);
    if (end < 0) break;
    kept.push(write);
    rest = lines.slice(end + 1).join('\n');
  }
  return kept.length ? [...kept, rest].join('\n') : String(command ?? '');
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'esac', 'coproc']);
// Wrapper name -> options that take a separate argument; positional: how many operands precede the command.
const WRAPPERS = {
  command: { arg: [] }, builtin: { arg: [] }, exec: { arg: ['-a'] }, nohup: { arg: [] }, setsid: { arg: [] },
  time: { arg: ['-f', '-o', '--format', '--output'] }, nice: { arg: ['-n', '--adjustment'] },
  env: { arg: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'] },
  sudo: { arg: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '--user', '--group', '--chdir', '--host', '--prompt', '--role', '--type', '--other-user', '--command-timeout', '--close-from'] },
  doas: { arg: ['-u', '-C'] },
  xargs: { arg: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--max-lines', '--eof', '--replace', '--process-slot-var'] },
  timeout: { arg: ['-s', '-k', '--signal', '--kill-after'], positional: 1 },
  stdbuf: { arg: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  ionice: { arg: ['-c', '-n', '-p', '-P', '-u', '--class', '--classdata'] },
  chroot: { arg: ['--userspec', '--groups'], positional: 1 },
  watch: { arg: ['-n', '-d', '--interval', '--differences'] },
  nsenter: { arg: ['-t', '--target'] }, unshare: { arg: [] }, flock: { arg: ['-w', '-E', '--timeout', '--conflict-exit-code'], positional: 1 },
};
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'busybox']);
const GIT_ARG_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);
const GIT_FLAG_OPTS = new Set(['-P', '-p', '--paginate', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-lazy-fetch', '--exec-path', '--list-cmds', '--html-path', '--man-path', '--info-path', '--version', '--help', '--no-advice']);

// A413-01: every git built-in of git 2.43 (git --list-cmds=builtins,main,others),
// without the third-party filter-repo and subtree. A subcommand outside this list is an alias from a
// config file or an external git-<name> program: it can run anything, so it is read as a push.
const GIT_KNOWN = new Set(('add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap checkout checkout-index '
  + 'checkout--worker check-ref-format cherry cherry-pick clean clone column commit commit-graph commit-tree config count-objects credential credential-cache '
  + 'credential-cache--daemon credential-store daemon describe diagnose diff diff-files diff-index difftool difftool--helper diff-tree fast-export fast-import fetch '
  + 'fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep hash-object help '
  + 'hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit '
  + 'maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs '
  + 'merge-resolve merge-subtree mergetool merge-tree mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id pickaxe prune '
  + 'prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https '
  + 'repack replace request-pull rerere reset restore revert rev-list rev-parse rm send-pack shell sh-i18n--envsubst shortlog show show-branch show-index show-ref '
  + 'sparse-checkout stage stash status stripspace submodule submodule--helper switch symbolic-ref tag unpack-file unpack-objects update-index update-ref '
  + 'update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree').split(' '));
// A413-01: git reads configuration, and so aliases and program settings, from the
// environment. Any GIT_* variable set for a command is treated as a configuration override that can
// run anything (fail closed), except these variables, which only change identity, tracing or pathspec
// parsing and cannot name a program or another configuration source.
const GIT_ENV_BENIGN = /^GIT_(TERMINAL_PROMPT|TRACE\w*|AUTHOR_(NAME|EMAIL|DATE)|COMMITTER_(NAME|EMAIL|DATE)|OPTIONAL_LOCKS|ADVICE|FLUSH|PROGRESS_DELAY|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|NO_REPLACE_OBJECTS|MERGE_VERBOSITY|REDACT_COOKIES|CONFIG_NOSYSTEM|NO_LAZY_FETCH)$/;
const isGitEnvOverride = (word) => { const m = /^(GIT_[A-Za-z0-9_]*)(\+?=|$)/.exec(word); return Boolean(m) && !GIT_ENV_BENIGN.test(m[1]); };
// -c keys that name a program, a hook directory, another config file or a transport (alias.* is
// expanded instead, see the git branch of classifyWords).
const GIT_PROGRAM_KEY = /^(include|includeif|credential|gpg|filter|pager|uploadpack|receivepack|url|protocol|ssh|man|web|browser|difftool|mergetool|instaweb|sendemail|submodule|safe|trace2|uploadarchive|merge\.[^=]*\.driver|diff\.[^=]*\.(textconv|command)|remote\.[^=]*\.(uploadpack|receivepack|proxy|vcs)|http\.[^=]*proxy|interactive\.difffilter|sequence\.editor|core\.(sshcommand|pager|editor|hookspath|fsmonitor|gitproxy|askpass|alternaterefscommand|worktree|attributesfile|excludesfile))(\.|=|$)/i;
// Commands whose operands are data only: a protected word in their arguments ("grep -rn 'git push'
// docs", echo "rm -rf") is text, not a command (audit A413-04). rg is data only without its
// program-running options.
const DATA_COMMANDS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'ls', 'true', 'false', 'test', '[', 'basename', 'dirname', 'realpath', 'readlink', 'stat', 'cut', 'tr', 'cmp', 'nl', 'tac', 'rev', 'pwd']);
const RG_PROGRAM_OPTS = /^--(pre|pre-glob|hostname-bin)(=|$)/;
const ENV_EXPORTERS = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);

// Rules applied to the canonical form of one segment (name, then the remaining words).
const CANONICAL_RULES = [
  [/^git (push|send-pack|receive-pack|upload-pack|upload-archive|http-push|http-backend|shell|daemon|instaweb|imap-send|request-pull|remote-\S+|credential\S*|difftool|mergetool|web--browse)(\s|$)/, 'git.push'],
  // A413-05: other history- and ref-changing forms.
  [/^git reset\b.*\s--(keep|merge)(\s|$)/, 'git.history.rewrite'],
  [/^git update-ref\b.*\s(-d|--stdin)(\s|$)/, 'git.ref.delete'],
  [/^git update-ref\b/, 'git.history.rewrite'],
  [/^git branch\b.*\s(-[a-zA-Z]*[fMC][a-zA-Z]*|--force)(\s|$)/, 'git.history.rewrite'],
  [/^git tag\b.*\s(-[a-zA-Z]*d[a-zA-Z]*|--delete)(\s|$)/, 'git.ref.delete'],
  [/^git tag\b.*\s(-[a-zA-Z]*f[a-zA-Z]*|--force)(\s|$)/, 'git.history.rewrite'],
  [/^git (filter-branch|replace|prune)(\s|$)/, 'git.history.rewrite'],
  [/^git gc\b.*\s--prune(=|\s|$)/, 'git.history.rewrite'],
  [/^git reflog (expire|delete)(\s|$)/, 'git.history.rewrite'],
  [/^git worktree (remove|prune)(\s|$)/, 'git.worktree.remove'],
  [/^git (checkout\b.*\s-B|switch\b.*\s(-C|--force-create))(\s|$)/, 'git.history.rewrite'],
  [/^git notes (remove|prune)(\s|$)/, 'git.history.rewrite'],
  [/^git reset\b.*\s--hard\b/, 'git.reset.hard'],
  [/^git branch\b.*\s(-[a-zA-Z]*[dD][a-zA-Z]*|--delete)(\s|$)/, 'git.branch.delete'],
  [/^git clean\b.*\s(-[a-zA-Z]*f[a-zA-Z]*|--force)(\s|$)/, 'fs.delete'],
  [/^git checkout\b.*\s(--|-[a-zA-Z]*f[a-zA-Z]*|--force)(\s|$)/, 'fs.delete'],
  [/^git (restore)\b/, 'fs.delete'],
  [/^git switch\b.*\s(-[a-zA-Z]*f[a-zA-Z]*|--force|--discard-changes)(\s|$)/, 'fs.delete'],
  [/^git stash (drop|clear)\b/, 'fs.delete'],
  [/^(rm|shred|unlink)(\s|$)/, 'fs.delete'],
  [/^find\b.*\s-delete(\s|$)/, 'fs.delete'],
];
const UNRESOLVED = { action: 'shell.unresolved', class: DESTRUCTIVE };

function rulesFor(text, rules) {
  const out = [];
  for (const [re, op] of rules) if (re.test(text)) out.push({ action: op, class: classify(op) });
  return out;
}
const best = (list) => list.reduce((a, b) => (b && (!a || rankOf(b) > rankOf(a)) ? b : a), null);

// Classifies one segment (array of words). Returns the list of plausible results.
function classifyWords(words, depth) {
  if (depth > 12) return [{ ...UNRESOLVED, segment: words.map((w) => w.text).join(' ') }];
  let i = 0;
  const results = [];
  const override = (seg) => results.push({ action: 'git.config.override', class: classify('git.config.override'), segment: seg });
  while (i < words.length && ((!words[i].dyn && KEYWORDS.has(words[i].text)) || /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[i].text))) {
    // A413-01: GIT_CONFIG_PARAMETERS=..., GIT_CONFIG_COUNT=..., GIT_EXEC_PATH=... before
    // any command (or alone, for later commands of the line) is a git configuration override.
    if (isGitEnvOverride(words[i].text)) override(words.slice(i).map((x) => x.text).join(' '));
    i++;
  }
  if (i >= words.length) return results;
  const w = words[i];
  // "[" alone is the test command, not a glob.
  if (w.dyn && w.text !== '[') return [...results, { ...UNRESOLVED, segment: words.slice(i).map((x) => x.text).join(' ') }];
  const name = w.text.replace(/^.*\//, '');
  const rest = words.slice(i + 1);
  // A dynamic word may name any variable, so it counts as a git configuration override, except for a
  // plain export whose name is written out (export NAME=$VALUE): the name is known and is not a git
  // variable, and only the value comes from an expansion, as for NAME=$VALUE before a command.
  // declare, typeset, local and readonly keep the strict rule (declare -n makes a reference to any name).
  const plainExport = name === 'export' && !rest.some((x) => x.text.startsWith('-'));
  const namedValue = (x) => plainExport && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x.text);
  if (ENV_EXPORTERS.has(name)) for (const x of rest) if ((x.dyn && !namedValue(x)) || isGitEnvOverride(x.text)) { override([name, ...rest.map((y) => y.text)].join(' ')); break; }
  // A413-02: git's own programs called directly (/usr/lib/git-core/git-push, git-commit,
  // git-send-pack...) are read as "git <sub>".
  if (/^git-[A-Za-z0-9]/.test(name)) return [...results, ...classifyWords([{ text: 'git', dyn: false }, { text: name.slice(4), dyn: false }, ...rest], depth + 1)];
  const recurseText = (text) => { const r = shellSegments(text, 1); const out = r.error ? [{ ...UNRESOLVED, segment: text }] : []; for (const sg of r.segments) out.push(...classifyWords(sg, depth + 1)); return out; };

  if (WRAPPERS[name]) {
    const spec = WRAPPERS[name]; const branches = [];
    const walk = (j, positional) => {
      while (j < rest.length) {
        const t = rest[j];
        if (t.dyn) { branches.push(rest.slice(j)); return; }
        if (name === 'env' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t.text)) { if (isGitEnvOverride(t.text)) override(rest.slice(j).map((x) => x.text).join(' ')); j++; continue; }
        if (t.text === '--') { j++; break; }
        if (t.text.startsWith('-') && t.text.length > 1 && name !== 'command' || (name === 'command' && /^-[pvV]+$/.test(t.text))) {
          const opt = t.text.split('=')[0];
          // env -S STRING splits STRING into the command and its first words. A413-06:
          // also the attached (-S'git push') and clustered (-iS 'git push') forms; the words after the
          // string are its operands; a string with $ or a backslash (env expands ${VAR} and \_) or from
          // an expansion is unresolved.
          const split = name === 'env' && (opt === '--split-string' || /^-[a-zA-Z0-9]*S/.test(t.text) && !t.text.startsWith('--'));
          if (split) {
            const eq = opt === '--split-string'; const attached = eq ? t.text.slice(t.text.indexOf('=') + 1) : t.text.slice(t.text.indexOf('S') + 1);
            const own = eq ? t.text.includes('=') : attached.length > 0; const vw = own ? t : rest[j + 1];
            const v = own ? attached : vw?.text ?? ''; const next = own ? j + 1 : j + 2;
            if (vw?.dyn || /[$\\]/.test(v)) results.push({ ...UNRESOLVED, segment: [name, ...rest.map((x) => x.text)].join(' ') });
            results.push(...recurseText([v, ...rest.slice(next).map((x) => x.text)].join(' ')));
            j = next; continue;
          }
          if (spec.arg.includes(opt) && !t.text.includes('=')) { j += 2; continue; }
          if (spec.arg.some((a) => a.length === 2 && t.text.startsWith(a) && t.text.length > 2)) { j++; continue; }
          if (/^-\d+$/.test(t.text) || spec.arg.includes(opt) || t.text.startsWith('--')) { j++; continue; }
          // Unknown short option: it may take an argument. Read it both ways (fail closed).
          walk(j + 2, positional); j++; continue;
        }
        if (positional > 0) { positional--; j++; continue; }
        break;
      }
      branches.push(rest.slice(j));
    };
    walk(0, spec.positional ?? 0);
    // xargs adds words read from its input: the command it runs gets an unknown last operand
    // (so "xargs git" is a git call with an unknown subcommand).
    for (const b of branches) results.push(...classifyWords(name === 'xargs' && b.length ? [...b, { text: '$', dyn: true }] : b, depth + 1));
    return results;
  }
  if (name === 'eval') return [...results, ...recurseText(rest.map((x) => x.text).join(' '))];
  if (SHELLS.has(name)) {
    let k = name === 'busybox' ? -1 : rest.findIndex((x) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x.text));
    if (name === 'busybox') return [...results, ...classifyWords(rest, depth + 1)];
    if (k >= 0) { const sc = rest[k + 1]; if (!sc) return results; if (sc.dyn) return [...results, { ...UNRESOLVED, segment: sc.text }]; return [...results, ...recurseText(sc.text)]; }
    // A shell that reads its commands from standard input ("echo 'git push' | sh", bash -s)
    // runs text the parser cannot see. It is unresolved (fail closed); a shell given a script file
    // keeps its previous reading.
    if (rest.some((x) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(x.text)) || !rest.some((x) => !x.text.startsWith('-') && !x.text.startsWith('+'))) return [...results, { ...UNRESOLVED, segment: [name, ...rest.map((x) => x.text)].join(' ') }];
    return results;
  }
  if (name === 'git') {
    const branches = []; const aliases = {};
    const walk = (j) => {
      while (j < rest.length) {
        const t = rest[j];
        if (t.dyn) { branches.push({ sub: null, j }); return; }
        if (!t.text.startsWith('-')) break;
        const opt = /^-c[^-]/.test(t.text) ? '-c' : t.text.split('=')[0];
        // A413-01: --config-env takes its value from the environment, unseen: override.
        if (opt === '--config-env') { override(`git ${rest.map((x) => x.text).join(' ')}`); j += t.text.includes('=') ? 1 : 2; continue; }
        if (opt === '--exec-path' && t.text.includes('=')) { override(`git ${rest.map((x) => x.text).join(' ')}`); j++; continue; }
        if (opt === '-c' && t.text.length === 2 && rest[j + 1]?.dyn) { override(`git ${rest.map((x) => x.text).join(' ')}`); j += 2; continue; }
        if (opt === '-c') { const v0 = t.text.length > 2 && !t.text.startsWith('-c=') ? t.text.slice(2) : rest[j + 1]?.text ?? ''; if (GIT_PROGRAM_KEY.test(v0)) override(`git ${rest.map((x) => x.text).join(' ')}`); }
        if (opt === '-c' || opt === '--config-env') { const v = t.text.length > 2 && opt === '-c' && !t.text.startsWith('-c=') ? t.text.slice(2) : rest[j + 1]?.text ?? ''; const m = /^alias\.([^=]+)=(.*)$/s.exec(v); if (m) aliases[m[1]] = m[2]; else if (/^alias\./i.test(v)) aliases['*'] = ''; j += t.text.length > 2 ? 1 : 2; continue; }
        if (opt === '-C' && t.text.length > 2) { j++; continue; }
        if (GIT_ARG_OPTS.has(opt)) { j += t.text.includes('=') ? 1 : 2; continue; }
        if (GIT_FLAG_OPTS.has(opt)) { j++; continue; }
        walk(j + 2); j++;
      }
      branches.push({ sub: rest[j] ?? null, j });
    };
    walk(0);
    for (const { sub, j } of branches) {
      if (j >= rest.length) continue;
      if (!sub || sub.dyn) { results.push({ action: 'git.push', class: classify('git.push'), segment: `git ${rest.slice(j).map((x) => x.text).join(' ')}` }); continue; }
      const tail = rest.slice(j + 1).map((x) => x.text).join(' ');
      // A413-04: "git <built-in> --help" or "-h" only prints help (an alias cannot shadow a built-in).
      if (GIT_KNOWN.has(sub.text) && (tail === '--help' || tail === '-h') && aliases['*'] === undefined) continue;
      if (aliases[sub.text] !== undefined) {
        const body = aliases[sub.text];
        results.push(...(body.startsWith('!') ? recurseText(`${body.slice(1)} ${tail}`) : recurseText(`git ${body} ${tail}`)));
        continue;
      }
      if (aliases['*'] !== undefined) results.push({ action: 'git.push', class: classify('git.push'), segment: `git ${sub.text} ${tail}` });
      // A413-01: not a built-in, so an alias from a config file or an external program.
      if (!GIT_KNOWN.has(sub.text)) { results.push({ action: 'git.push', class: classify('git.push'), segment: `git ${sub.text}${tail ? ` ${tail}` : ''}` }); continue; }
      const canon = `git ${sub.text}${tail ? ` ${tail}` : ''}`;
      for (const r of [...rulesFor(canon, CANONICAL_RULES), ...rulesFor(canon, COMMAND_RULES)]) results.push({ ...r, segment: canon });
    }
    return results;
  }
  if (name === 'find') {
    for (let j = 0; j < rest.length; j++) {
      if (/^-(exec|execdir|ok|okdir)$/.test(rest[j].text)) {
        let e = j + 1; while (e < rest.length && rest[e].text !== ';' && rest[e].text !== '+') e++;
        results.push(...classifyWords(rest.slice(j + 1, e), depth + 1)); j = e;
      }
    }
  }
  // A413-04: the operands of a data-only command are text, not commands.
  if (DATA_COMMANDS.has(name) && !(name === 'rg' && rest.some((x) => x.dyn || RG_PROGRAM_OPTS.test(x.text)))) return results;
  const canon = [name, ...rest.map((x) => x.text)].join(' ');
  for (const r of [...rulesFor(canon, CANONICAL_RULES), ...rulesFor(canon, COMMAND_RULES)]) results.push({ ...r, segment: canon });
  return results;
}

/**
 * Every protected reading of a command line, one entry per segment (most severe first). Empty when
 * nothing protected was found. Used by the agent hooks, which check each entry. `root` is the project
 * folder, when the caller knows it (withoutFileText).
 */
export function classifyCommandAll(command, { root = null } = {}) {
  const cmd = withoutFileText(command, { root });
  const out = [];
  const { segments, error } = shellSegments(cmd);
  if (error) out.push({ ...UNRESOLVED, segment: cmd });
  for (const sg of segments) {
    const b = best(classifyWords(sg, 0).filter((r) => REQUIRES_APPROVAL.has(r.class) || r.action === 'decision.approve'));
    if (b) out.push(b);
  }
  // The raw-text rules are kept for a line the parser could not read. A413-04: they no
  // longer run on a parsed line, where they matched protected words inside arguments
  // (grep -rn "git push" docs); every parsed segment already gets the same rules on its canonical form.
  const raw = error ? best(rulesFor(cmd, COMMAND_RULES)) : null;
  if (raw && !out.some((r) => r.action === raw.action)) out.push({ ...raw, segment: cmd });
  return out.sort((a, b) => rankOf(b) - rankOf(a));
}

export function classifyCommand(command) {
  const cmd = String(command ?? '');
  const all = classifyCommandAll(cmd);
  if (all.length) return { action: all[0].action, class: all[0].class };
  const other = shellSegments(withoutFileText(cmd)).error ? best(rulesFor(cmd, COMMAND_RULES)) : null;
  if (other) return { action: other.action, class: other.class };
  if (READ_ONLY_COMMANDS.test(cmd) && !SHELL_COMPOSITION.test(cmd) && !FIND_WRITES.test(cmd) && !WRITING_OPTIONS.test(unquote(cmd)) && !cmd.includes('$')) return { action: 'shell.read', class: READ_ONLY };
  return { action: 'shell.exec', class: LOCAL_WRITE };
}
