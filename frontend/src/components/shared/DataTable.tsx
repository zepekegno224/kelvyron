// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { tr } from '../../i18n';

export interface Column<T> {
  key: string;
  /** Column title: English marked N_() (translated here with tr()) or already translated. */
  header: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  /** Hide on narrow screens to keep the table readable. */
  hideOnMobile?: boolean;
  /** Numbers are right aligned. */
  align?: 'left' | 'right';
  className?: string;
  /**
   * Role in the stacked card layout used below the md breakpoint. Defaults: the first column is
   * 'primary', a column keyed 'status' is the 'badge' (top right), every other column is 'meta'.
   */
  mobile?: 'primary' | 'badge' | 'meta' | 'hide';
}

type Sort = { key: string; dir: 'asc' | 'desc' };

function mobileRole<T>(c: Column<T>, i: number): NonNullable<Column<T>['mobile']> {
  return c.mobile ?? (i === 0 ? 'primary' : c.key === 'status' ? 'badge' : 'meta');
}

export function DataTable<T>({ rows, columns, rowKey, onRowClick, caption, initialSort, selectedKey }: {
  rows: T[]; columns: Column<T>[]; rowKey: (row: T) => string; onRowClick?: (row: T) => void;
  caption: string; initialSort?: { key: string; dir: 'asc' | 'desc' }; selectedKey?: string | null;
}) {
  const [sort, setSort] = useState<Sort | null>(initialSort ?? null);
  const wide = useMediaQuery('(min-width: 768px)');
  // A table that fits its card keeps its header stuck under the page header while the page scrolls.
  // One whose columns do not fit scrolls sideways inside the card instead (a sideways scroll box
  // cannot leave its header stuck to the page), never cut at the card edge. Until measured: scrolls.
  const box = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(true);
  useLayoutEffect(() => {
    const el = box.current;
    const table = el?.firstElementChild as HTMLElement | null;
    if (!el || !table || typeof ResizeObserver !== 'function') return undefined;
    const check = () => setScrolls(table.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el); ro.observe(table);
    return () => ro.disconnect();
  }, [wide]);
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort?.key);
    if (!sort || !col?.sortValue) return rows;
    const get = col.sortValue;
    return [...rows].sort((a, b) => {
      const va = get(a), vb = get(b);
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }, [rows, columns, sort]);

  const toggle = (key: string) =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  if (!wide) return <CardList rows={sorted} columns={columns} rowKey={rowKey} onRowClick={onRowClick} caption={caption} selectedKey={selectedKey} sort={sort} setSort={setSort} />;

  return (
    <div ref={box} className={`relative ${scrolls ? 'overflow-x-auto' : 'overflow-x-visible'}`} data-scrolls={scrolls}>
      <table className="w-full border-separate border-spacing-0 text-left text-[13px]">
        <caption className="sr-only">{tr(caption)}</caption>
        <thead>
          <tr className="text-xs text-faint">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              const Icon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
              const right = c.align === 'right';
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={`h-9 whitespace-nowrap border-b border-border bg-surface px-4 font-medium ${scrolls ? '' : 'md:sticky md:top-12 md:z-10'} ${right ? 'text-right' : ''} ${c.hideOnMobile ? 'hidden md:table-cell' : ''} ${c.className ?? ''}`}
                >
                  {c.sortValue ? (
                    <button type="button" onClick={() => toggle(c.key)} className={`group inline-flex items-center gap-1 transition-colors hover:text-text ${active ? 'text-text' : ''} ${right ? 'flex-row-reverse' : ''}`}>
                      {tr(c.header)} <Icon aria-hidden className={`size-3 ${active ? '' : 'opacity-0 group-hover:opacity-100'}`} />
                    </button>
                  ) : tr(c.header)}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const key = rowKey(row);
            const selected = selectedKey === key;
            return (
              <tr
                key={key}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(row); } } : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                aria-selected={onRowClick ? selected : undefined}
                className={`group/row transition-colors ${onRowClick ? 'cursor-pointer hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-offset-[-2px]' : ''} ${selected ? 'bg-primary/[0.07]' : ''}`}
              >
                {columns.map((c, i) => (
                  <td key={c.key} className={`relative border-b border-border px-4 py-2 align-middle group-last/row:border-b-0 ${c.align === 'right' ? 'text-right tabular-nums' : ''} ${c.hideOnMobile ? 'hidden md:table-cell' : ''} ${c.className ?? ''}`}>
                    {i === 0 && selected && <span aria-hidden className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary" />}
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Stacked rows for phones: same column definitions, same sort state and selection. */
function CardList<T>({ rows, columns, rowKey, onRowClick, caption, selectedKey, sort, setSort }: {
  rows: T[]; columns: Column<T>[]; rowKey: (row: T) => string; onRowClick?: (row: T) => void; caption: string;
  selectedKey?: string | null; sort: Sort | null; setSort: (s: Sort | null) => void;
}) {
  const sortable = columns.filter((c) => c.sortValue);
  const id = useId();
  const roles = columns.map((c, i) => [c, mobileRole(c, i)] as const);
  const primary = roles.filter(([, r]) => r === 'primary').map(([c]) => c);
  const badges = roles.filter(([, r]) => r === 'badge').map(([c]) => c);
  const meta = roles.filter(([, r]) => r === 'meta').map(([c]) => c);
  return (
    <div>
      {sortable.length > 0 && (
        <div className="flex items-center justify-end gap-2 border-b border-border px-4 py-2 text-xs text-muted">
          <label htmlFor={id}>{tr('Sort by')}</label>
          <span className="relative flex items-center">
            <select id={id} value={sort?.key ?? ''} onChange={(e) => setSort(e.target.value ? { key: e.target.value, dir: sort?.dir ?? 'asc' } : null)}
              className="h-8 appearance-none rounded-md border border-border bg-surface-2 pl-2.5 pr-7 text-[13px] text-text focus:border-primary focus:outline-none">
              {!sort && <option value="">{tr('Default')}</option>}
              {sortable.map((c) => <option key={c.key} value={c.key}>{tr(c.header)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-2 size-3.5 text-faint" />
          </span>
          <button type="button" disabled={!sort} onClick={() => sort && setSort({ key: sort.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
            aria-label={sort?.dir === 'desc' ? tr('Sorted descending, switch to ascending') : tr('Sorted ascending, switch to descending')}
            className="grid size-8 place-items-center rounded-md border border-border bg-surface-2 text-text disabled:opacity-50">
            {sort?.dir === 'desc' ? <ArrowDown aria-hidden className="size-3.5" /> : <ArrowUp aria-hidden className="size-3.5" />}
          </button>
        </div>
      )}
      <ul aria-label={tr(caption)} className="divide-y divide-border">
        {rows.map((row) => {
          const key = rowKey(row);
          const selected = selectedKey === key;
          const body = (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 break-words">{primary.map((c) => <div key={c.key}>{c.render(row)}</div>)}</div>
                {badges.length > 0 && <div className="flex shrink-0 flex-col items-end gap-1">{badges.map((c) => <div key={c.key}>{c.render(row)}</div>)}</div>}
              </div>
              {meta.length > 0 && (
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12.5px]">
                  {meta.map((c) => (
                    <div key={c.key} className="min-w-0">
                      <dt className="text-[11.5px] text-faint">{tr(c.header)}</dt>
                      <dd className="min-w-0 break-words">{c.render(row)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          );
          return (
            <li key={key} className="relative">
              {selected && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary" />}
              {onRowClick ? (
                <div role="button" tabIndex={0} aria-pressed={selected} onClick={() => onRowClick(row)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(row); } }}
                  className={`block w-full cursor-pointer px-4 py-3 text-left text-[13px] transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-offset-[-2px] ${selected ? 'bg-primary/[0.07]' : ''}`}>
                  {body}
                </div>
              ) : <div className="px-4 py-3 text-[13px]">{body}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
