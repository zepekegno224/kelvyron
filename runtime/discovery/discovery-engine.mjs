// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Universal, read-only project discovery. Produces a project profile with every fact tagged
// DETECTED, VERIFIED, ASSUMED, UNKNOWN or UNAVAILABLE.
import { existsSync } from 'node:fs';
import { readRegularFile } from '../core/util/fs.mjs';
import { basename, join } from 'node:path';
import { walk } from '../core/util/fs.mjs';
import { now } from '../core/util/ids.mjs';
import { detectStack } from './detectors.mjs';
import { classify, recommendMode } from './classifier.mjs';
import { buildCapabilities } from './capabilities.mjs';
import { isSecretFile } from '../security/secret-redaction.mjs';

const fact = (value, status, evidence = []) => ({ value, status, evidence });

function purposeFromReadme(root, rel) {
  const readme = rel.find((r) => /^readme(\.(md|rst|txt))?$/i.test(r));
  if (!readme) return fact(null, 'UNKNOWN', ['no README found']);
  const r = readRegularFile(join(root, readme), { maxBytes: 1024 * 1024 });
  if (!r.buf) return fact(null, 'UNKNOWN', [`${readme} is not a readable regular file`]);
  const text = r.buf.toString('utf8');
  const para = text.split(/\n\s*\n/).map((p) => p.replace(/^#+\s.*$/gm, '').replace(/!\[.*?\]\(.*?\)|<[^>]+>/g, '').trim()).find((p) => p.length > 30);
  return para ? fact(para.slice(0, 400), 'DETECTED', [readme]) : fact(null, 'UNKNOWN', [`${readme} has no descriptive paragraph`]);
}

export async function discover(root, { git, configuredMode, aiProviders = [], agentProviders = [], probeTools = true, maxFiles = 5000 } = {}) {
  const files = await walk(root, { maxFiles });
  const truncated = files.length >= maxFiles;
  const { stack, extCount, relFiles } = detectStack(root, files);
  const classification = classify({ relFiles, stack, extCount, configuredMode });
  const capabilities = buildCapabilities({ stack, aiProviders, agentProviders, probeTools });
  const gitInfo = git?.isRepo() ? git.status() : { repository: false };
  let name = basename(root);
  let nameEv = ['directory name'];
  for (const m of ['package.json', 'composer.json']) {
    if (existsSync(join(root, m))) { try { const n = JSON.parse(readRegularFile(join(root, m), { maxBytes: 1024 * 1024 }).buf.toString('utf8')).name; if (n) { name = n; nameEv = [m]; break; } } catch { /* ignore */ } }
  }
  const docs = relFiles.filter((r) => /\.(md|mdx|rst|adoc)$/i.test(r)).slice(0, 50);
  const secretFiles = relFiles.filter(isSecretFile);
  const risks = [];
  if (gitInfo.repository && !gitInfo.clean) risks.push(fact('Uncommitted changes in the working tree; agent work must not overwrite them', 'VERIFIED', ['git status']));
  if (secretFiles.length) risks.push(fact(`Secret-bearing files present (${secretFiles.length}); excluded from AI context`, 'DETECTED', secretFiles.slice(0, 5)));
  if (classification.types.includes('SOFTWARE_PROJECT') && !(stack.testFrameworks ?? []).length && !(stack.testCommands ?? []).length) risks.push(fact('No automated test framework detected', 'DETECTED', ['no test configuration found']));
  if (classification.types.includes('SOFTWARE_PROJECT') && !(stack.ci ?? []).length) risks.push(fact('No CI pipeline detected', 'DETECTED', ['no CI configuration found']));
  if (truncated) risks.push(fact(`Discovery stopped at ${maxFiles} files; results may be incomplete`, 'VERIFIED', []));
  const missing = [];
  if (classification.types.includes('SOFTWARE_PROJECT')) {
    if (!capabilities.some((c) => c.id === 'test-execution')) missing.push('test-execution');
    if (!capabilities.some((c) => c.id === 'ci-cd')) missing.push('ci-cd');
  }
  if (!aiProviders.some((a) => a.health?.status === 'HEALTHY')) missing.push('ai-model-access');
  if (!agentProviders.some((a) => a.available)) missing.push('agent-execution');
  const t = new Set(classification.types);
  const workflows = [];
  if (t.has('SOFTWARE_PROJECT') || t.has('INFRASTRUCTURE_PROJECT')) workflows.push('project-discovery', 'software-delivery');
  if (t.has('STARTUP_PROJECT') || t.has('BUSINESS_PROJECT') || t.has('EMPTY_WORKSPACE')) workflows.push('startup-launch');
  workflows.push('objective-delivery', 'generic-plan');
  return {
    id: 'current', generatedAt: now(), root,
    identity: { name: fact(name, 'DETECTED', nameEv), git: gitInfo.repository ? fact({ branch: gitInfo.branch, head: gitInfo.head, clean: gitInfo.clean }, 'VERIFIED', ['git']) : fact(null, 'UNAVAILABLE', ['not a git repository']) },
    classification, recommendedMode: recommendMode(classification),
    purpose: purposeFromReadme(root, relFiles),
    stack, capabilities,
    missingCapabilities: missing,
    constraints: [fact('Discovery is read-only', 'VERIFIED', ['implementation'])],
    risks, documentation: docs, secretFilesExcluded: secretFiles.length,
    stats: { files: relFiles.length, truncated, sourceFilesByLanguage: extCount },
    gitWarnings: gitInfo.repository && !gitInfo.clean ? { modified: gitInfo.modified.length, untracked: gitInfo.untracked.length, staged: gitInfo.staged.length } : null,
    recommendedWorkflows: [...new Set(workflows)],
  };
}
