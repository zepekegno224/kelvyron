#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// MOCK of the Claude Code and Codex CLIs for the automated suite. It reproduces the argument
// conventions and the output formats observed from the real CLIs (claude 2.1.x stream-json events,
// codex 0.153.x exec --json JSONL events), and performs real file changes so verification can be
// tested. It is NOT the real provider. First argument: "claude" or "codex".
// Behavior: FAKE_MODE = ok | review-approve | review-reject | review-writes | slow | auth-error |
// rate-limit | no-result | no-result-once | unreadable | unreadable-once | crash | broken-install | analysis-invalid | analysis-invalid-once | analysis-unmet | analysis-unmet-once | analysis-writes | scratch | review-tests | review-translated | review-translated-not | review-unchecked | review-unmet | review-translated-unchecked | review-numbered | review-rephrased-once | review-rephrased | network-once | network-outside | busy (writes a line every 100 ms for FAKE_BUSY_MS). FAKE_AUTH = in | out.
// FAKE_ARGS_LOG = file receiving argv lines. A read-only ANALYSIS mission answers with
// the work output of the AI path (summary, content, findings, criteria) and changes nothing.
// FAKE_PROMPT_LOG = file receiving the mission prompt. A read-only JUDGEMENT mission answers with
// FAKE_JUDGEMENT (JSON), by default a critic that agrees, and FAKE_JUDGEMENT_RETRY once refused.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const [kind, ...argv] = process.argv.slice(2);
// FAKE_CLAUDE_MODE / FAKE_CODEX_MODE: a mode for one provider only (the other one keeps FAKE_MODE).
// model-refused (codex): the model is refused for the account, as Codex says it.
const mode = process.env[`FAKE_${String(kind).toUpperCase()}_MODE`] ?? process.env.FAKE_MODE ?? 'ok';
if (process.env.FAKE_ARGS_LOG) appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind, argv, cwd: process.cwd(), mission: process.env.KELVYRON_MISSION_ID ?? null, agentSession: process.env.KELVYRON_AGENT_SESSION ?? null, hasClaudeCodeMarker: Boolean(process.env.CLAUDECODE) })}\n`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (argv[0] === '--version') { process.stdout.write(kind === 'claude' ? '9.9.9 (Claude Code)\n' : 'codex-cli 9.9.9\n'); process.exit(0); }
if (kind === 'claude' && argv[0] === 'auth' && argv[1] === 'status') {
  const loggedIn = process.env.FAKE_AUTH !== 'out';
  out({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', apiProvider: 'firstParty', email: 'someone@example.com', orgId: 'org-secret-id', subscriptionType: 'max' });
  process.exit(0);
}
if (kind === 'codex' && argv[0] === 'login' && argv[1] === 'status') {
  if (process.env.FAKE_AUTH === 'out') { process.stderr.write('Not logged in\n'); process.exit(1); }
  process.stdout.write('Logged in using ChatGPT\n'); process.exit(0);
}

// The CLI dies at startup with a Node stack trace (seen live: a Codex update without its binary).
if (mode === 'broken-install') {
  process.stderr.write("file:///opt/codex/bin/codex.js:100\n    throw new Error(\n          ^\n\nError: Missing optional dependency @openai/codex-linux-x64. Reinstall Codex: npm install -g @openai/codex@latest\n    at findBinary (file:///opt/codex/bin/codex.js:100:11)\n    at main (file:///opt/codex/bin/codex.js:120:3)\n\nNode.js v24.18.0\n");
  process.exit(1);
}

const prompt = readFileSync(0, 'utf8');
const criteria = [...prompt.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]);
const review = /independent REVIEW/.test(prompt);
const analysis = /read-only ANALYSIS/.test(prompt);
// A read-only JUDGEMENT (autonomy critic or author without an API key): FAKE_JUDGEMENT is the JSON
// answer (default: the critic agrees).
const judgement = /read-only JUDGEMENT/.test(prompt);
if (process.env.FAKE_PROMPT_LOG) appendFileSync(process.env.FAKE_PROMPT_LOG, `${prompt}\n----\n`);
const objective = prompt.match(/OBJECTIVE: (.+)/)?.[1] ?? '';
// The *-once modes answer badly until KELVYRON has refused a first answer, then correctly.
const refusedBefore = /YOUR PREVIOUS ANSWER WAS REFUSED/.test(prompt);
const noBlock = mode === 'no-result' || (mode === 'no-result-once' && !refusedBefore);
// unreadable: the block is there, but its JSON is broken (the last brace is left out).
const unreadable = mode === 'unreadable' || (mode === 'unreadable-once' && !refusedBefore);

async function work() {
  if (mode === 'slow') await sleep(30000);
  if (judgement) {
    // FAKE_JUDGEMENT_RETRY: the answer once KELVYRON has refused a first one.
    const again = /YOUR PREVIOUS ANSWER WAS REFUSED/.test(prompt) && process.env.FAKE_JUDGEMENT_RETRY;
    if (again) return JSON.parse(process.env.FAKE_JUDGEMENT_RETRY);
    return process.env.FAKE_JUDGEMENT ? JSON.parse(process.env.FAKE_JUDGEMENT) : { verdict: 'agree', summary: 'The work meets the objective', issues: [] };
  }
  if (analysis) {
    if (mode === 'analysis-writes') writeFileSync('analyst-was-here.txt', 'x\n');
    // analysis-pause: the host writes meanwhile (a parallel task saving its deliverable).
    if (mode === 'analysis-pause') await sleep(Number(process.env.FAKE_PAUSE_MS) || 2500);
    if (mode === 'analysis-invalid' || (mode === 'analysis-invalid-once' && !refusedBefore)) return { summary: 'Looked at it', criteria: [], filesChanged: [] };
    return { summary: `Analysis of: ${objective}`, content: `## Scope\n${objective}\n\n## Constraints\nNone found in the workspace.\n\n## Open questions\n- Who decides the budget?`,
      findings: [{ statement: 'The budget is not stated', level: 'UNKNOWN' }, { statement: 'Assume one delivery team', level: 'ASSUMPTION', limitations: 'not confirmed' }],
      assumptions: ['One delivery team'], openQuestions: ['Who decides the budget?'], researchPlan: ['Ask the owner for the budget'],
      criteria: criteria.map((c) => ({ criterion: c, met: !(mode === 'analysis-unmet' || (mode === 'analysis-unmet-once' && !refusedBefore)), evidence: 'see the Scope and Open questions sections' })), filesChanged: [] };
  }
  if (review) {
    if (mode === 'review-writes') writeFileSync('reviewer-was-here.txt', 'x\n');
    const reject = mode === 'review-reject';
    // review-typography: the criteria come back with typographic apostrophes, in reverse order (seen live with Codex).
    // review-tests: reports the test results KELVYRON put in its context (one line per command).
    if (mode === 'review-tests') return { summary: 'Reviewed the change', verdict: 'APPROVE', criteria: criteria.map((c) => ({ criterion: c, met: true, evidence: 'inspected src/feature.txt' })), findings: [], filesChanged: [],
      testsRun: /^### task:.*:review-tests$/m.test(prompt) ? [...prompt.matchAll(/^- `([^`]+)`: (PASSED|FAILED|NOT RUN)/gm)].map((m) => `${m[1]} => ${m[2]}`) : [], limitations: [] };
    // review-unchecked: the last criterion could not be checked (seen live: no temporary directory).
    if (mode === 'review-unchecked') return { summary: 'Reviewed by reading', verdict: 'APPROVE', criteria: criteria.map((c, i) => (i === criteria.length - 1 ? { criterion: c, met: null, evidence: 'cannot create a temporary directory' } : { criterion: c, met: true, evidence: 'inspected src/feature.txt' })), findings: [], filesChanged: [], testsRun: [], limitations: ['read-only'] };
    // review-unmet: the last criterion was checked and does not hold.
    if (mode === 'review-unmet') return { summary: 'Reviewed the change', verdict: 'REQUEST_CHANGES', criteria: criteria.map((c, i) => ({ criterion: c, met: i !== criteria.length - 1, evidence: i === criteria.length - 1 ? 'no test is reported' : 'inspected src/feature.txt' })), findings: [], filesChanged: [], testsRun: [], limitations: [], testsRunByKelvyron: [{ command: 'claimed-by-the-agent', result: 'PASS' }] };
    // review-translated: the criteria come back translated (seen live with Codex in a French project).
    // review-translated-NOT: the same, the first one assessed as not met.
    // review-numbered: rephrased criteria plus entries of its own, the right ones carrying their number.
    // review-rephrased(-once): the same without numbers (-once: until KELVYRON refused a first answer).
    const reworded = (numbered) => [...criteria.map((c, i) => ({ ...(numbered ? { n: i + 1 } : {}), criterion: `Point ${i + 1} reworded`, met: true, evidence: 'inspected src/feature.txt' })), { criterion: 'A criterion of an earlier task', met: false, evidence: 'not asked' }];
    if (mode === 'review-numbered' || mode === 'review-rephrased' || (mode === 'review-rephrased-once' && !refusedBefore)) return { summary: 'Reviewed the change', verdict: 'APPROVE', criteria: reworded(mode === 'review-numbered'), findings: [], filesChanged: [], testsRun: [], limitations: [] };
    if (mode.startsWith('review-translated')) return { summary: 'Relecture faite', verdict: 'APPROVE', criteria: criteria.map((c, i) => ({ criterion: `Critère ${i + 1} traduit en français.`, met: i === 0 && mode === 'review-translated-not' ? false : i === 0 && mode === 'review-translated-unchecked' ? null : true, evidence: 'src/feature.txt inspecté' })), findings: [], filesChanged: [], testsRun: [], limitations: [] };
    if (mode === 'review-typography') return { summary: 'Reviewed the change', verdict: 'APPROVE', criteria: criteria.map((c) => ({ criterion: c.replace(/'/g, '\u2019'), met: true, evidence: 'inspected src/feature.txt' })).reverse(), findings: [], filesChanged: [], testsRun: [], limitations: [] };
    return { summary: 'Reviewed the change', verdict: reject ? 'REQUEST_CHANGES' : 'APPROVE', criteria: criteria.map((c) => ({ criterion: c, met: !reject, evidence: reject ? 'src/feature.txt lacks input validation' : 'inspected src/feature.txt' })),
      findings: reject ? [{ severity: 'high', file: 'src/feature.txt', issue: 'no input validation', recommendation: 'validate input' }] : [{ severity: 'low', file: 'src/feature.txt', issue: 'naming', recommendation: 'optional' }], filesChanged: [], testsRun: [], limitations: [] };
  }
  // "ask": the agent asks the person first; resumed with the answer, it writes it into the file.
  // NEEDS-TEST-FILE in the objective: the question names a file outside the task (and paths KELVYRON
  // must drop). ASKS-AFTER-WRITING: it changes a file outside the task before asking.
  if (mode === 'ask') {
    const answer = prompt.match(/ANSWER FROM THE PERSON: (.+)/)?.[1];
    if (!answer) {
      if (prompt.includes('ASKS-AFTER-WRITING')) writeFileSync('notes.txt', 'written before asking\n');
      return { summary: 'Need a decision before writing', question: 'Which greeting should the feature use: hello or bonjour?', ...(prompt.includes('NEEDS-TEST-FILE') ? { filesNeeded: ['tests/feature.test.js', '../outside.txt', '.kelvyron/config.yaml', 'src/feature.txt', '.'] } : {}), criteria: criteria.map((c) => ({ criterion: c, met: false, evidence: 'waiting for the answer' })), filesChanged: [], testsRun: [], limitations: [] };
    }
    mkdirSync('src', { recursive: true });
    writeFileSync('src/feature.txt', `implemented: ${answer}\n`);
    if (prompt.includes('THE PERSON ALSO ALLOWED YOU TO CHANGE: tests/feature.test.js')) { mkdirSync('tests', { recursive: true }); writeFileSync('tests/feature.test.js', `// expects ${answer}\n`); }
    return { summary: `Wrote the greeting ${answer}`, criteria: criteria.map((c) => ({ criterion: c, met: true, evidence: 'src/feature.txt written' })), filesChanged: ['src/feature.txt'], testsRun: [], limitations: [] };
  }
  mkdirSync('src', { recursive: true });
  writeFileSync('src/feature.txt', `implemented: ${objective}\n`);
  // scratch: tries the feature on sample data in the scratch directory named in the prompt.
  if (mode === 'scratch') {
    const dir = prompt.match(/^SCRATCH DIRECTORY: (\S+)\//m)?.[1];
    if (dir) { mkdirSync(`${dir}/sample`, { recursive: true }); writeFileSync(`${dir}/sample/TODO.md`, '- [ ] try\n'); }
    if (process.env.FAKE_ARGS_LOG) appendFileSync(process.env.FAKE_ARGS_LOG, `${JSON.stringify({ kind: 'scratch', dir: dir ?? null })}\n`);
  }
  return { summary: 'Added src/feature.txt', criteria: criteria.map((c) => ({ criterion: c, met: true, evidence: 'src/feature.txt written' })), filesChanged: ['src/feature.txt'], testsRun: [], limitations: [] };
}
const block = (r) => `Done.\nKELVYRON_RESULT_BEGIN\n${JSON.stringify(r)}\nKELVYRON_RESULT_END`;
const answer = (r) => (noBlock ? 'done, trust me' : unreadable ? block(r).replace('}\nKELVYRON_RESULT_END', '\nKELVYRON_RESULT_END') : block(r));

if (kind === 'claude') {
  const session = flag('--resume') ?? randomUUID();
  out({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: session, tools: ['Bash', 'Write'], model: 'fake-model', permissionMode: flag('--permission-mode'), apiKeySource: 'none', claude_code_version: '9.9.9' });
  if (mode === 'auth-error') {
    out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: 'Invalid API key. Please run /login', session_id: session, num_turns: 1, usage: { input_tokens: 0, output_tokens: 0 }, total_cost_usd: 0 });
    process.exit(1);
  }
  if (mode === 'rate-limit') {
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1 }, session_id: session });
    out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'Rate limit reached', session_id: session, num_turns: 1, usage: { input_tokens: 1, output_tokens: 0 }, total_cost_usd: 0 });
    process.exit(1);
  }
  if (mode === 'crash') { process.stderr.write('fatal: internal error\n'); process.exit(3); }
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: 'src/feature.txt' } }] }, session_id: session });
  // busy: at work for FAKE_BUSY_MS, saying so as a real agent does.
  if (mode === 'busy') for (const end = Date.now() + Number(process.env.FAKE_BUSY_MS); Date.now() < end; await sleep(100)) out({ type: 'assistant', message: { content: [{ type: 'text', text: 'still at work' }] }, session_id: session });
  const r = await work();
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: false }] }, session_id: session });
  // network-once: the connection is lost after the files are written, as Claude Code says it (seen
  // live after a sleep); the resumed session finishes. network-outside also writes outside its scope.
  if (mode === 'network-outside') writeFileSync('outside.txt', 'x\n');
  if ((mode === 'network-once' && !flag('--resume')) || mode === 'network-outside') {
    out({ type: 'result', subtype: 'success', is_error: true, result: "API Error: Couldn't connect through your proxy (ERR_PROXY_TUNNEL) \u2014 the proxy refused the tunnel: check its credentials and that it allows this host", session_id: session, num_turns: 2, usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0 });
    process.exit(1);
  }
  const text = answer(r);
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: session });
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session, num_turns: 2, duration_ms: 5, usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 }, total_cost_usd: 0.0123, permission_denials: [] });
  out({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: session });
  process.exit(0);
}

if (kind === 'codex') {
  const resume = argv[0] === 'exec' && argv[1] === 'resume';
  const last = flag('-o');
  const thread = resume ? argv[argv.length - 2] : randomUUID();
  out({ type: 'thread.started', thread_id: thread });
  out({ type: 'turn.started' });
  if (mode === 'auth-error') { process.stderr.write('Error: 401 Unauthorized: please run codex login\n'); out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1); }
  if (mode === 'rate-limit') { out({ type: 'error', message: 'stream error: 429 Too Many Requests, usage limit reached' }); out({ type: 'turn.failed', error: { message: 'usage limit reached' } }); process.exit(1); }
  if (mode === 'model-refused') { out({ type: 'error', message: "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account." }); out({ type: 'turn.failed', error: { message: "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account." } }); process.exit(1); }
  if (mode === 'crash') { process.stderr.write('panic\n'); process.exit(101); }
  out({ type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: null, status: 'in_progress' } });
  out({ type: 'item.completed', item: { id: 'item_0', type: 'command_execution', command: 'ls', aggregated_output: 'src\n', exit_code: 0, status: 'completed' } });
  const r = await work();
  if (!review) out({ type: 'item.completed', item: { id: 'item_1', type: 'file_change', changes: [{ path: 'src/feature.txt', kind: 'add' }], status: 'completed' } });
  const text = answer(r);
  out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text } });
  out({ type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 60, reasoning_output_tokens: 0 } });
  if (last) writeFileSync(last, text);
  process.exit(0);
}
process.stderr.write(`unknown fake kind ${kind}\n`); process.exit(2);
