// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// LIVE test: real missions executed by the real Codex CLI through the runtime (NOT a mock).
// Not part of "npm test". It uses your existing Codex login and may incur usage.
// Run explicitly: BOOTSTRAP_LIVE_CODEX=1 node --test tests/live/codex.live.mjs
import { test } from 'node:test';
import { liveMissionAndContinuation } from './agent-cli-common.mjs';

test('LIVE Codex: auth detection, mission, JSONL events, session continuation', { timeout: 900000 }, async (t) => {
  if (process.env.BOOTSTRAP_LIVE_CODEX !== '1') { t.skip('set BOOTSTRAP_LIVE_CODEX=1 to run (uses your Codex account)'); return; }
  await liveMissionAndContinuation(t, 'codex', { codex: { command: 'codex', sandbox: 'workspace-write' } });
});
