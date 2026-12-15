// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Writing rule given to every model that writes text for KELVYRON: the system prompt of every AI
// call (adapters/ai-providers/ai-service.mjs) and the prompt of every agent mission
// (adapters/agent-providers/base.mjs missionPrompt).
export const WRITING_RULES = 'Writing rule: never use the em dash character "\u2014" in any text you write (deliverables, summaries, findings, comments, documentation). Use a comma, a colon, parentheses or a new sentence instead.';
