// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { Download } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { useAdapterQuery } from '../control/useQuery';
import { ApiResponseError } from '../../services/api/errors';
import { dateTime } from '../../utils/format';
import { locale, tr } from '../../i18n';

const size = (n: number | null) => {
  if (n === null) return null;
  const f = (x: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(x);
  return n >= 1024 * 1024 ? tr('{n} MB', { n: f(n / (1024 * 1024)) }) : tr('{n} KB', { n: f(Math.max(0.1, n / 1024)) });
};

/**
 * The publication exports of one deliverable version ("kelvyron deliverable export"), each with a
 * Download button. Nothing is shown when the version has none, or when the runtime predates the
 * deliverable endpoints. The file is fetched with the session and saved by the browser; it is never
 * opened in the page.
 */
export function ExportDownloads({ id, version }: { id: string; version: number }) {
  const { adapter } = useRuntime();
  const q = useAdapterQuery(`dlv:${id}`, (a) => a.getDeliverable(id));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = q.status === 'success' ? q.data.versions.find((v) => v.version === version)?.exports ?? [] : [];
  if (!files.length) return null;
  const save = async (name: string) => {
    setBusy(name); setError(null);
    try {
      const blob = await adapter.downloadDeliverableExport(id, version, name);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      setError(e instanceof ApiResponseError && e.code === 'INTEGRITY'
        ? tr('The file changed after it was exported, so it is not served. Export it again with "kelvyron deliverable export".')
        : e instanceof ApiResponseError && e.status === 404
          ? tr('The file is no longer there. Export it again with "kelvyron deliverable export".')
          : tr('The download failed.'));
    } finally { setBusy(null); }
  };
  return (
    <div className="mt-2" data-testid="deliverable-exports">
      <p className="mb-1 text-xs text-faint">{tr('Exported files')}</p>
      <ul className="flex flex-wrap gap-1.5">
        {files.map((f) => (
          <li key={f.name}>
            <button type="button" onClick={() => void save(f.name)} disabled={busy !== null} title={f.exportedAt ? tr('Exported {date}', { date: dateTime(f.exportedAt) }) : undefined}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-medium text-text transition-colors hover:bg-surface-3 disabled:opacity-60">
              <Download aria-hidden className="size-3.5 shrink-0" />
              <span>{busy === f.name ? tr('Downloading') : tr('Download')}</span>
              <span className="font-normal text-muted">{f.format.toUpperCase()}{f.draft ? `, ${tr('working draft')}` : ''}{f.sizeBytes !== null ? `, ${size(f.sizeBytes)}` : ''}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
