// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { ShieldAlert } from 'lucide-react';
import type { WebAuthState } from '../../types/domain';
import { Mono } from '../shared/Card';
import { visibleText } from '../../utils/visible';

/**
 * Cycle 2.16. In the default in-process approver mode, web approval decisions and provider key
 * changes are read-only: any program running as the same account could add its own passkey to a
 * store it can write. This notice says so and gives the exact commands to install the separate
 * approver identity, as the runtime sent them.
 */
export function ApproverIdentityNotice({ auth, what }: { auth: WebAuthState | null; what: string }) {
  if (!auth?.approverDaemonRequired) return null;
  return (
    <section role="note" aria-labelledby="approver-identity-title" data-testid="approver-identity-notice"
      className="mb-5 space-y-2 rounded-md border border-warning/40 bg-warning/[0.06] p-3.5 text-[13px]">
      <p id="approver-identity-title" className="flex items-center gap-2 font-semibold"><ShieldAlert aria-hidden className="size-4 text-warning" />Read-only: {what} need the separate approver identity</p>
      <p className="text-muted">{auth.readOnlyReason ? visibleText(auth.readOnlyReason) : 'Install the approver identity to decide from the browser.'}</p>
      {auth.installSteps.length > 0 && (
        <>
          <p className="text-muted">Install the approver identity (review the scripts first; the first command changes nothing):</p>
          <ol className="list-decimal space-y-1 pl-5" data-testid="approver-install-steps">
            {auth.installSteps.map((step) => <li key={step}><Mono>{visibleText(step)}</Mono></li>)}
          </ol>
        </>
      )}
      <p className="text-xs text-faint">Meanwhile decide in your terminal: <Mono>bootstrap approval grant ID</Mono> or <Mono>bootstrap approval reject ID --reason TEXT</Mono>. Details: docs/security.md, "Separate approver identity".</p>
    </section>
  );
}
