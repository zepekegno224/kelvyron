// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Claude Code integration entry points. The execution adapter lives in the runtime so the
// orchestrator and this integration share one implementation.
export { ClaudeCodeProvider } from '../../../runtime/adapters/agent-providers/claude-code.mjs';
export const HOOK_SCRIPT = new URL('../hooks/pretooluse-guard.mjs', import.meta.url).pathname;
export const SKILL_FILE = new URL('../SKILL.md', import.meta.url).pathname;
