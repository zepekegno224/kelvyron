// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Codex integration entry points. The execution adapter lives in the runtime.
export { CodexProvider } from '../../../runtime/adapters/agent-providers/codex.mjs';
export const AGENTS_FILE = new URL('../AGENTS.md', import.meta.url).pathname;
