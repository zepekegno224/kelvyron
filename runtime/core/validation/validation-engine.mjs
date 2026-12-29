// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Validation Engine. Every check yields a record with target, method, execution status, result,
// evidence, timestamp, validator and limitations. A check that did not execute is never PASS.
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync, constants as FS } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { validate as schemaValidate } from '../util/schema.mjs';
import { now } from '../util/ids.mjs';
import { reportedFor } from './criteria-text.mjs';
import { containsSecret, redactString } from '../../security/secret-redaction.mjs';

export const RESULT = Object.freeze({ PASS: 'PASS', FAIL: 'FAIL', SKIP: 'SKIP', UNKNOWN: 'UNKNOWN' });
export const EVIDENCE_LEVELS = Object.freeze(['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING', 'ESTIMATE', 'ASSUMPTION', 'HYPOTHESIS', 'RECOMMENDATION', 'UNKNOWN']);
const SOURCED = new Set(['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING']);

const record = (target, method, executed, result, evidence, limitations = []) => ({
  target, method, executionStatus: executed ? 'EXECUTED' : 'NOT_EXECUTED', result: executed ? result : (result === 'PASS' ? 'UNKNOWN' : result),
  evidence, timestamp: now(), validator: 'kelvyron.validation-engine', limitations,
});

const METHODS = {
  schema(target, { schema }, output) {
    const errors = schemaValidate(schema, output);
    return record(target, 'schema', true, errors.length ? 'FAIL' : 'PASS', errors.length ? errors.slice(0, 10) : 'output matches schema');
  },

  // Output must report each acceptance criterion with met=true and non-empty evidence. Self-reported
  // success without evidence is not accepted.
  // R-1: with independentGate set (the task's declared test command, run by KELVYRON
  // in the validation sandbox before this check), a criterion the agent reported unmet while that
  // command PASSED is not a hard FAIL: the agent may simply have been unable to run it. The result
  // is UNKNOWN (human review), never PASS. A FAILED test command fails the task on its own.
  // met: null is a criterion that could not be checked: UNKNOWN, neither PASS nor FAIL.
  // With review set (a code review made by KELVYRON's mission), "met" is what the reviewer found:
  // finding a criterion unmet is its work and is listed as foundNotMet, not failed. A criterion the
  // reviewer did not assess (assessed: false) is unmet like any other.
  acceptance(target, { criteria = [], independentGate = null, review = false }, output, _engine, prior = []) {
    if (!criteria.length) return record(target, 'acceptance', true, 'SKIP', 'no acceptance criteria defined', ['nothing to evaluate']);
    const reported = Array.isArray(output?.criteria) ? output.criteria : [];
    const missing = []; const unmet = []; const noEvidence = []; const notChecked = []; const foundNotMet = [];
    for (const [i, c] of criteria.entries()) {
      const r = reportedFor(reported, criteria, i);
      if (!r) missing.push(c);
      else if (r.met === null) notChecked.push(c);
      else if (review && r.met === false && r.assessed !== false) foundNotMet.push(c);
      else if (r.met !== true) unmet.push(c);
      else if (!r.evidence || String(r.evidence).trim().length < 3) noEvidence.push(c);
    }
    const gate = independentGate ? prior.find((r) => r.gateId === independentGate) : null;
    const independent = gate ? { gateId: independentGate, result: gate.result } : null;
    const result = unmet.length ? (gate?.result === 'PASS' ? 'UNKNOWN' : 'FAIL') : missing.length || noEvidence.length || notChecked.length ? 'UNKNOWN' : 'PASS';
    return record(target, 'acceptance', true, result, { missing, unmet, noEvidence, ...(notChecked.length ? { notChecked } : {}), ...(foundNotMet.length ? { foundNotMet } : {}), evaluated: criteria.length, verification: 'AGENT_REPORTED', ...(independent ? { independentTest: independent } : {}) },
      ['criteria evaluation is reported by the executor (AGENT_REPORTED) and checked for completeness and evidence; criteria KELVYRON can check itself are verified by separate checks (method files)']);
  },

  // Quality gates, detected test commands and any custom command are WORKSPACE_DERIVED_EXECUTION:
  // the code they run (scripts, tests, package.json, build files) can be changed by an agent. They
  // run only through the injected sandboxed runner (runtime/security/execution-boundary.mjs), never
  // on the host. Without a runner, or when the sandbox is unavailable, nothing runs (fail closed).
  async command(target, { command, cwd, timeoutMs = 300000, writable = 'none' }, _output, engine) {
    if (!command) return record(target, 'command', false, 'SKIP', 'no command configured');
    if (!engine?.commandRunner) return record(target, 'command', false, 'UNKNOWN', { command, security: 'NOT_EXECUTED: no sandboxed runner; workspace-derived commands never run on the host' }, ['command not executed']);
    const r = await engine.commandRunner({ command, cwd, timeoutMs, writable });
    if (!r.sandboxed) return record(target, 'command', false, 'UNKNOWN', { command, executionClass: r.executionClass, security: redactString(String(r.error)) }, ['command not executed: sandbox unavailable (fail closed)']);
    if (r.error && r.status == null) return record(target, 'command', false, 'UNKNOWN', { command, executionClass: r.executionClass, sandboxed: true, error: redactString(String(r.error)) }, ['command could not be executed']);
    if (r.status === 127) return record(target, 'command', false, 'SKIP', `command not found: ${command}`, ['tool unavailable inside the validation sandbox']);
    const tail = redactString(`${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(-2000));
    return record(target, 'command', true, r.status === 0 ? 'PASS' : 'FAIL', { command, exitCode: r.status, signal: r.signal ?? null, outputTail: tail, executionClass: r.executionClass, sandboxed: true, workspace: writable === 'copy' ? 'disposable copy' : 'read-only' });
  },

  files(target, { paths = [], root = '.' }) {
    const missing = paths.filter((p) => !existsSync(resolve(root, p)));
    return record(target, 'files', true, missing.length ? 'FAIL' : 'PASS', missing.length ? { missing } : { present: paths });
  },

  // A criterion "<path> contains "<text>"": KELVYRON reads the file itself. Only a regular file
  // inside the workspace is read (no link followed, no "..", at most 2 MB); the result says whether
  // the text was found, never what the file holds.
  contains(target, { path: p, text, root = '.' }) {
    const base = resolve(root);
    const fail = (why) => record(target, 'contains', true, 'FAIL', { path: p, found: false, reason: why });
    if (typeof p !== 'string' || !p || typeof text !== 'string' || !text) return record(target, 'contains', false, 'UNKNOWN', 'invalid criterion');
    const file = resolve(base, p);
    const rel = relative(base, file);
    if (!rel || rel.startsWith('..') || rel.split(sep).includes('..')) return fail('outside the workspace');
    let real;
    try { real = realpathSync(resolve(file, '..')); } catch { return fail('missing'); }
    let baseReal; try { baseReal = realpathSync(base); } catch { return fail('missing'); }
    if (real !== baseReal && !real.startsWith(baseReal + sep)) return fail('outside the workspace');
    let st; try { st = lstatSync(file); } catch { return fail('missing'); }
    if (!st.isFile()) return fail(st.isSymbolicLink() ? 'a link, not a file' : 'not a regular file');
    const MAX = 2 * 1024 * 1024;
    let fd;
    try {
      fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
      const fs2 = fstatSync(fd);
      if (!fs2.isFile()) return fail('not a regular file');
      if (fs2.size > MAX) return record(target, 'contains', false, 'UNKNOWN', { path: p, reason: 'file larger than 2 MB: not read' }, ['large files are not searched']);
      const buf = Buffer.alloc(fs2.size);
      let off = 0; while (off < buf.length) { const n = readSync(fd, buf, off, buf.length - off, off); if (!n) break; off += n; }
      const found = buf.subarray(0, off).toString('utf8').includes(text);
      return record(target, 'contains', true, found ? 'PASS' : 'FAIL', { path: p, found });
    } catch { return fail('unreadable'); } finally { if (fd !== undefined) closeSync(fd); }
  },

  nonEmpty(target, _opts, output) {
    const text = typeof output === 'string' ? output : output?.content ?? output?.summary ?? '';
    return record(target, 'nonEmpty', true, String(text).trim().length > 0 ? 'PASS' : 'FAIL', { length: String(text).length });
  },

  secrets(target, _opts, output) {
    const text = typeof output === 'string' ? output : JSON.stringify(output ?? '');
    return record(target, 'secrets', true, containsSecret(text) ? 'FAIL' : 'PASS', containsSecret(text) ? 'output contains secret-like values' : 'no secret patterns detected',
      ['pattern based detection; cannot detect every secret format']);
  },

  // Research evidence: every finding has an evidence level; sourced findings need source, url or
  // reference, retrieval date and excerpt. Unsourced numeric claims presented as facts fail.
  evidence(target, _opts, output) {
    const findings = Array.isArray(output?.findings) ? output.findings : [];
    if (!findings.length) return record(target, 'evidence', true, 'SKIP', 'no findings to evaluate');
    const problems = [];
    findings.forEach((f, i) => {
      if (!EVIDENCE_LEVELS.includes(f.level)) problems.push(`finding ${i}: invalid evidence level ${f.level}`);
      if (SOURCED.has(f.level)) {
        for (const k of ['source', 'reference', 'retrievedAt', 'excerpt']) if (!f[k]) problems.push(`finding ${i}: ${f.level} requires ${k}`);
      }
    });
    return record(target, 'evidence', true, problems.length ? 'FAIL' : 'PASS', problems.length ? problems.slice(0, 20) : `${findings.length} findings correctly classified`);
  },

  // Independent observation of what an agent changed (git status before/after), compared to scope.
  scope(target, { observedChanges, outOfScope = [] }) {
    if (!observedChanges) return record(target, 'scope', true, 'SKIP', 'file changes could not be observed (no git repository)', ['scope not independently verified']);
    return record(target, 'scope', true, outOfScope.length ? 'FAIL' : 'PASS', outOfScope.length ? { outOfScope } : { observedChanges });
  },

  human(target, { review }) {
    if (!review) return record(target, 'human', false, 'UNKNOWN', 'awaiting human review', ['requires a human reviewer']);
    return record(target, 'human', true, review.accepted ? 'PASS' : 'FAIL', { reviewer: review.reviewer, note: review.note });
  },
};

export class ValidationEngine {
  constructor({ audit, commandRunner = null } = {}) { this.audit = audit; this.commandRunner = commandRunner; this.methods = { ...METHODS }; }
  register(name, fn) { this.methods[name] = fn; }

  async run(target, checks, output) {
    const results = [];
    for (const c of checks) {
      const fn = this.methods[c.method];
      if (!fn) { results.push({ ...record(target, c.method, false, 'UNKNOWN', `unknown validation method ${c.method}`), mandatory: c.mandatory !== false }); continue; }
      try { results.push({ ...(await fn(target, c, output, this, results)), mandatory: c.mandatory !== false, ...(c.gateId ? { gateId: c.gateId } : {}) }); } catch (e) {
        results.push({ ...record(target, c.method, false, 'UNKNOWN', `validator error: ${e.message}`), mandatory: c.mandatory !== false });
      }
    }
    const status = aggregate(results);
    this.audit?.record('validation.result', { target, status, results: results.map((r) => ({ method: r.method, result: r.result })) });
    return { target, status, results };
  }
}

// Aggregate: any mandatory FAIL -> FAIL; all mandatory PASS (or SKIP for documented non-applicable
// checks marked skippable) -> PASS; otherwise UNKNOWN. Never PASS if a mandatory check did not run.
export function aggregate(results) {
  const mandatory = results.filter((r) => r.mandatory !== false);
  if (mandatory.some((r) => r.result === 'FAIL')) return 'FAIL';
  if (!mandatory.length) return 'UNKNOWN';
  if (mandatory.every((r) => r.result === 'PASS' || (r.result === 'SKIP' && r.executionStatus === 'EXECUTED'))) {
    return mandatory.some((r) => r.result === 'PASS') ? 'PASS' : 'UNKNOWN';
  }
  return 'UNKNOWN';
}
