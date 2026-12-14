// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ConnectionState } from '../services/api/adapter';
import type { InteractionModel } from '../types/domain';

/** Live update channel, in words. */
export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  connecting: 'Connecting', open: 'Live', reconnecting: 'Reconnecting', closed: 'Closed', unsupported: 'No live updates',
};

/**
 * Interaction model, in words. The runtime value (CLI_FIRST, AGENT_FIRST) is kept for the terminal
 * and the docs; the interface says what it means for the person using it.
 */
export const INTERACTION_MODEL: Record<InteractionModel, { label: string; detail: string }> = {
  CLI_FIRST: {
    label: 'You drive, agents run in the sandbox',
    detail: 'You start work from this interface or the terminal. Claude Code and Codex run as missions confined in the KELVYRON sandbox, and approvals and provider changes can be made here.',
  },
  AGENT_FIRST: {
    label: 'An agent session drives',
    detail: 'An agent session (Claude Code or Codex) claims tasks through the bootstrap CLI and its guard hook. Because that agent is not confined, starting agent tasks, changing provider keys and granting sensitive, destructive or external approvals are turned off.',
  },
};
