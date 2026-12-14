// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Evidence-based project classification with confidence. Multiple classifications are allowed.
import { extname, basename } from 'node:path';
import { DOC_EXT, OFFICE_EXT } from './detectors.mjs';

const BUSINESS_WORDS = /(business[-_ ]?plan|strategy|market|pitch|investor|budget|forecast|finance|pricing|customer|sales|marketing|okr|roadmap|swot|canvas|proposal|operations)/i;
const STARTUP_WORDS = /(startup|pitch[-_ ]?deck|mvp|lean[-_ ]?canvas|business[-_ ]?model[-_ ]?canvas|fundrais|seed|go[-_ ]?to[-_ ]?market|value[-_ ]?proposition)/i;

export function classify({ relFiles, stack, extCount, configuredMode }) {
  const files = relFiles.filter((r) => !r.startsWith('.git/') && !r.startsWith('.kelvyron/') && !r.startsWith('.bootstrap/'));
  const evidence = {};
  const scores = {};
  const put = (type, score, ev) => { scores[type] = Math.max(scores[type] ?? 0, score); (evidence[type] ??= []).push(ev); };
  if (files.length === 0) {
    return { types: ['EMPTY_WORKSPACE'], primary: 'EMPTY_WORKSPACE', confidence: 1, evidence: { EMPTY_WORKSPACE: ['no files outside .git and the KELVYRON folder'] }, scores: { EMPTY_WORKSPACE: 1 } };
  }
  const sourceCount = Object.entries(extCount).filter(([l]) => !['Shell', 'SQL', 'HCL'].includes(l)).reduce((a, [, n]) => a + n, 0);
  const manifests = (stack.runtimes ?? []).length;
  const docs = files.filter((f) => DOC_EXT.has(extname(f).toLowerCase())).length;
  const office = files.filter((f) => OFFICE_EXT.has(extname(f).toLowerCase())).length;
  const infra = (stack.infrastructure ?? []).filter((i) => !['Docker', 'Docker Compose'].includes(i.name));

  if (manifests) put('SOFTWARE_PROJECT', Math.min(1, 0.6 + 0.1 * manifests + Math.min(0.3, sourceCount / 100)), `runtime manifests: ${stack.runtimes.map((r) => r.name).join(', ')}`);
  if (sourceCount >= 3) put('SOFTWARE_PROJECT', Math.min(0.9, 0.4 + sourceCount / 50), `${sourceCount} source files`);
  if (infra.length) put('INFRASTRUCTURE_PROJECT', Math.min(1, 0.5 + 0.15 * infra.length), `infrastructure definitions: ${infra.map((i) => i.name).join(', ')}`);
  const docRatio = docs / files.length;
  if ((stack.docTools ?? []).length) put('DOCUMENTATION_PROJECT', 0.85, `documentation tooling: ${stack.docTools.map((d) => d.name).join(', ')}`);
  if (docs >= 2 && docRatio >= 0.6 && !manifests) put('DOCUMENTATION_PROJECT', Math.min(0.95, 0.5 + docRatio * 0.45), `${docs}/${files.length} files are documents`);
  const bizFiles = files.filter((f) => BUSINESS_WORDS.test(basename(f)));
  if (office + bizFiles.length >= 2 && sourceCount < 3) put('BUSINESS_PROJECT', Math.min(0.85, 0.4 + 0.1 * (office + bizFiles.length)), `business documents: ${[...new Set([...bizFiles, ...files.filter((f) => OFFICE_EXT.has(extname(f).toLowerCase()))])].slice(0, 5).join(', ')}`);
  const startupFiles = files.filter((f) => STARTUP_WORDS.test(basename(f)) && (DOC_EXT.has(extname(f).toLowerCase()) || OFFICE_EXT.has(extname(f).toLowerCase())));
  if (startupFiles.length) put('STARTUP_PROJECT', Math.min(0.85, 0.45 + 0.1 * startupFiles.length), `startup artifacts: ${startupFiles.slice(0, 5).join(', ')}`);
  if (configuredMode === 'STARTUP_MODE') put('STARTUP_PROJECT', 0.9, 'workspace configured in STARTUP_MODE');

  let types = Object.entries(scores).filter(([, s]) => s >= 0.45).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  if (types.length === 0) {
    return { types: ['UNKNOWN_PROJECT'], primary: 'UNKNOWN_PROJECT', confidence: 0.3, evidence: { UNKNOWN_PROJECT: [`${files.length} files without recognizable project signals`] }, scores };
  }
  if (types.length >= 2) {
    types = [...types, 'MIXED_PROJECT'];
    evidence.MIXED_PROJECT = [`multiple classifications: ${types.filter((t) => t !== 'MIXED_PROJECT').join(', ')}`];
  }
  return { types, primary: types[0], confidence: Math.round(scores[types[0]] * 100) / 100, evidence, scores };
}

export function recommendMode(classification) {
  const t = new Set(classification.types);
  if (classification.primary === 'STARTUP_PROJECT' || (t.has('STARTUP_PROJECT') && !t.has('SOFTWARE_PROJECT'))) return 'STARTUP_MODE';
  if (t.has('SOFTWARE_PROJECT') || t.has('INFRASTRUCTURE_PROJECT')) return 'PROJECT_MODE';
  return 'GENERIC_MODE';
}
