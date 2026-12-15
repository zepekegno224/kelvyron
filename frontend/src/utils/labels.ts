// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ConnectionState } from '../services/api/adapter';
import type { InteractionModel } from '../types/domain';
import { N_ } from '../i18n';

/** Live update channel, in words (English, shown with tr()). */
export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  connecting: N_('Connecting'), open: N_('Live'), reconnecting: N_('Reconnecting'), closed: N_('Closed'), unsupported: N_('No live updates'),
};

/**
 * Interaction model, in words. The runtime value (CLI_FIRST, AGENT_FIRST) is kept for the terminal
 * and the docs; the interface says what it means for the person using it.
 */
export const INTERACTION_MODEL: Record<InteractionModel, { label: string; detail: string }> = {
  CLI_FIRST: {
    label: N_('You drive, agents run in the sandbox'),
    detail: N_('You start work from this interface or the terminal. Claude Code and Codex run as missions confined in the KELVYRON sandbox, and approvals and provider changes can be made here.'),
  },
  AGENT_FIRST: {
    label: N_('An agent session drives'),
    detail: N_('An agent session (Claude Code or Codex) claims tasks through the kelvyron CLI and its guard hook. Because that agent is not confined, starting agent tasks, changing provider keys and granting sensitive, destructive or external approvals are turned off.'),
  },
};
