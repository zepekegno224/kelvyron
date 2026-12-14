#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// TEST AGENT used by the automated suite through the generic command agent provider. It reads the
// mission prompt from stdin, performs a real file change, and reports a result block. Behavior is
// selected with TEST_AGENT_MODE: ok | out-of-scope | no-result | fail.
import { readFileSync, writeFileSync } from 'node:fs';
const prompt = readFileSync(0, 'utf8');
const mode = process.env.TEST_AGENT_MODE ?? 'ok';
const criteria = [...prompt.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]);
if (mode === 'slow') { await new Promise((r) => setTimeout(r, 20000)); }
if (mode === 'fail') { process.stderr.write('simulated agent crash\n'); process.exit(3); }
writeFileSync('src/feature.txt', `implemented for ${prompt.match(/TASK: (.+)/)?.[1]}\n`);
if (mode === 'out-of-scope') writeFileSync('outside.txt', 'not allowed\n');
if (mode === 'no-result') { process.stdout.write('done, trust me\n'); process.exit(0); }
const result = { summary: 'Added src/feature.txt', criteria: criteria.map((c) => ({ criterion: c, met: true, evidence: 'src/feature.txt written and inspected' })), filesChanged: ['src/feature.txt'], testsRun: [], limitations: [] };
process.stdout.write(`Work complete.\nBOOTSTRAP_RESULT_BEGIN\n${JSON.stringify(result)}\nBOOTSTRAP_RESULT_END\n`);
