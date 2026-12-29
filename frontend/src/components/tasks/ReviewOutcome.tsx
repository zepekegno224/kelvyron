// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// What a review concluded. A review can ask for changes and the work still be accepted, so its
// verdict is shown to the person, not only to the agents.
import { AlertTriangle, Check } from 'lucide-react';
import type { ReviewOutcome } from '../../types/domain';
import { N_, tr } from '../../i18n';

const SEVERITY: Record<string, string> = { high: N_('high'), medium: N_('medium'), low: N_('low') };

export function ReviewFindings({ review, limit = 30 }: { review: ReviewOutcome; limit?: number }) {
  const listed = review.findings.slice(0, limit);
  if (!listed.length) return null;
  return (
    <>
      <ul className="space-y-2" aria-label={tr('Review findings')}>
        {listed.map((f, i) => {
          const severity = f.severity ? SEVERITY[f.severity.toLowerCase()] : undefined;
          return (
            <li key={i} className="break-words text-[13px]">
              <p>
                {f.severity && <span className="mr-1.5 rounded bg-surface-2 px-1.5 text-[11px] font-semibold text-muted">{severity ? tr(severity) : f.severity}</span>}
                {f.issue}
              </p>
              {f.file && <p className="font-mono text-[11.5px] text-muted">{f.file}</p>}
              {f.recommendation && <p className="text-xs text-muted">{tr('Recommendation: {text}', { text: f.recommendation })}</p>}
            </li>
          );
        })}
      </ul>
      {review.total > listed.length && <p className="text-xs text-faint">{tr('{n} more not shown here.', { n: review.total - listed.length })}</p>}
    </>
  );
}

export function ReviewVerdict({ review }: { review: ReviewOutcome }) {
  if (!review.verdict) return null;
  const changes = review.verdict === 'REQUEST_CHANGES';
  return (
    <p className={`flex items-center gap-2 text-[13px] font-semibold ${changes ? 'text-warning' : 'text-success'}`} data-testid="review-verdict">
      {changes ? <AlertTriangle aria-hidden className="size-4 shrink-0" /> : <Check aria-hidden className="size-4 shrink-0" />}
      {changes ? tr('The review asks for changes') : tr('The review approves the work')}
    </p>
  );
}
