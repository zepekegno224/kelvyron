// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { BadgeCheck, Download, FileText } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { useAdapterQuery } from '../control/useQuery';
import { ApiResponseError, describeError } from '../../services/api/errors';
import type { RuntimeAdapter } from '../../services/api/adapter';
import { dateTime } from '../../utils/format';
import { locale, tr } from '../../i18n';

const size = (n: number | null) => {
  if (n === null) return null;
  const f = (x: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(x);
  return n >= 1024 * 1024 ? tr('{n} MB', { n: f(n / (1024 * 1024)) }) : tr('{n} KB', { n: f(Math.max(0.1, n / 1024)) });
};

/** Fetches a recorded export with the session and has the browser save it (never opened in the page). */
async function saveExport(adapter: RuntimeAdapter, id: string, version: number, name: string) {
  const blob = await adapter.downloadDeliverableExport(id, version, name);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const btn = 'inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-medium text-text transition-colors hover:bg-surface-3 disabled:opacity-60';

/**
 * The publication documents of one deliverable version: Generate (PDF or HTML, as "kelvyron
 * deliverable export" does) for a signed-in person when the runtime offers it, and a Download button
 * for each document already generated. A version that is not approved is generated as a working
 * draft (marked as such). When the runtime allows web decisions, a signed-in person approves the
 * version with a passkey: the runtime signs a binding naming the version, its content hash and the
 * note, checked here before the passkey prompt. Otherwise approval stays on the CLI. Nothing is shown
 * when the runtime predates the deliverable endpoints. A document is fetched with the session and saved by the
 * browser; it is never opened in the page.
 */
export function ExportDownloads({ id, version }: { id: string; version: number }) {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const q = useAdapterQuery(`dlv:${id}`, (a) => a.getDeliverable(id));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const v = q.status === 'success' ? q.data.versions.find((x) => x.version === version) : undefined;
  const files = v?.exports ?? [];
  const offered = adapter.mode === 'live' && status.status === 'success' && status.data.capabilities.deliverableExport === true;
  const human = session.status === 'success' && session.data.kind === 'human';
  const canGenerate = offered && human && v !== undefined;
  const approved = v?.status === 'APPROVED';
  const canApprove = adapter.mode === 'live' && status.status === 'success' && status.data.capabilities.deliverableApproval === true
    && human && v !== undefined && !approved && v.sha256 !== null;
  const [approveNote, setApproveNote] = useState('');
  const [approving, setApproving] = useState(false);
  if (!files.length && !canGenerate && !canApprove) return null;

  const download = async (name: string) => {
    setBusy(name); setError(null);
    try {
      await saveExport(adapter, id, version, name);
    } catch (e) {
      setError(e instanceof ApiResponseError && e.code === 'INTEGRITY'
        ? tr('The file changed after it was generated, so it is not served. Generate it again.')
        : e instanceof ApiResponseError && e.status === 404
          ? tr('The file is no longer there. Generate it again.')
          : tr('The download failed.'));
    } finally { setBusy(null); }
  };
  const generate = async (format: 'pdf' | 'html') => {
    setBusy(`gen:${format}`); setError(null); setNote(null);
    try {
      const r = await adapter.generateDeliverableExport(id, version, format, !approved);
      q.reload();
      if (r.fallback) setNote(tr('No Chrome or Chromium was found on the runtime host, so the HTML was generated instead; it prints to PDF from any browser.'));
      await saveExport(adapter, id, version, r.name);
    } catch (e) {
      const info = describeError(e);
      setError(tr('The document could not be generated: {error}', { error: info.message }));
    } finally { setBusy(null); }
  };

  const approve = async () => {
    if (!v) return;
    setApproving(true); setError(null); setNote(null);
    try {
      const prepared = await adapter.prepareDeliverableApproval(id, version, { sha256: v.sha256 }, approveNote.trim());
      await adapter.confirmDeliverableApproval(prepared);
      setApproveNote('');
      setNote(tr('Version {version} is approved. Generate the document again to publish it without the draft mark.', { version }));
      q.reload();
    } catch (e) {
      const info = describeError(e);
      setError(e instanceof ApiResponseError && e.code === 'INTEGRITY'
        ? tr('The content of this version changed after it was produced, so it cannot be approved.')
        : e instanceof ApiResponseError && e.code === 'APPROVE_ON_CLI'
          ? tr('This runtime takes the approval of a deliverable in a terminal only.')
          : tr('The version could not be approved: {error}', { error: info.message }));
    } finally { setApproving(false); }
  };

  return (
    <div className="mt-2 space-y-2" data-testid="deliverable-exports">
      {canApprove && (
        <div data-testid="deliverable-approve" className="rounded-md border border-border p-2">
          <p className="mb-1 text-xs text-faint">{tr('Approve this version (confirmed with your passkey)')}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text" value={approveNote} maxLength={500} onChange={(e) => setApproveNote(e.target.value)}
              placeholder={tr('Note (optional)')} aria-label={tr('Approval note (optional)')} disabled={approving}
              className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-text placeholder:text-faint"
            />
            <button type="button" onClick={() => void approve()} disabled={approving || busy !== null} className={btn}>
              <BadgeCheck aria-hidden className="size-3.5 shrink-0" />
              <span>{approving ? tr('Approving') : tr('Approve version {version}', { version })}</span>
            </button>
          </div>
        </div>
      )}
      {canGenerate && (
        <div data-testid="deliverable-generate">
          <p className="mb-1 text-xs text-faint">{approved ? tr('Generate the document') : tr('Generate a working draft (this version is not approved)')}</p>
          <div className="flex flex-wrap gap-1.5">
            {(['pdf', 'html'] as const).map((f) => (
              <button key={f} type="button" onClick={() => void generate(f)} disabled={busy !== null} className={btn}>
                <FileText aria-hidden className="size-3.5 shrink-0" />
                <span>{busy === `gen:${f}` ? tr('Generating') : tr('Generate {format}', { format: f.toUpperCase() })}</span>
              </button>
            ))}
          </div>
          {!approved && !canApprove && <p className="mt-1 text-xs text-muted">{tr('To publish it without the draft mark, approve the version in a terminal:')} <code className="break-all font-mono">kelvyron deliverable approve</code></p>}
        </div>
      )}
      {files.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-faint">{tr('Exported files')}</p>
          <ul className="flex flex-wrap gap-1.5">
            {files.map((f) => (
              <li key={f.name}>
                <button type="button" onClick={() => void download(f.name)} disabled={busy !== null} title={f.exportedAt ? tr('Exported {date}', { date: dateTime(f.exportedAt) }) : undefined} className={btn}>
                  <Download aria-hidden className="size-3.5 shrink-0" />
                  <span>{busy === f.name ? tr('Downloading') : tr('Download')}</span>
                  <span className="font-normal text-muted">{f.format.toUpperCase()}{f.draft ? `, ${tr('working draft')}` : ''}{f.sizeBytes !== null ? `, ${size(f.sizeBytes)}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {note && <p role="status" className="text-xs text-muted">{note}</p>}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}
