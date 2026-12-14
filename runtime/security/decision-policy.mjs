// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Who may grant what, whatever the channel (CLI terminal or web passkey step-up).
// AGENT_FIRST (audit N-05): the agent runs unconfined as the same user, so no channel on this machine
// can prove a human decision for high-risk classes. Also refused while the project config is
// untrusted, since an agent could have changed the interaction mode.
import { isProjectConfigTrusted } from '../core/config/config.mjs';

export const HIGH_RISK_CLASSES = Object.freeze(['SENSITIVE', 'DESTRUCTIVE', 'EXTERNAL']);

/** Reason a grant of this approval record is refused by policy, or null when policy allows it. */
export function grantRefusal(rt, record, env) {
  if (!record || !HIGH_RISK_CLASSES.includes(record.class)) return null;
  if (rt.config.interaction === 'AGENT_FIRST') return `${record.class} approvals are disabled in AGENT_FIRST mode (the agent is not confined). Use CLI_FIRST with managed missions.`;
  if (!isProjectConfigTrusted(rt.root, env)) return `${record.class} approvals are disabled while the project config is untrusted (run "bootstrap config trust" after reviewing it). Use CLI_FIRST with managed missions.`;
  return null;
}
