// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Fragment, type ReactNode } from 'react';
import { locale, tr } from '../../i18n';

/**
 * Readable rendering of what an agent or the AI wrote: Markdown (headings, paragraphs, lists, tables,
 * quotes, code) or JSON (as labelled fields and lists). Everything becomes React text nodes: markup
 * in the content is never interpreted, and only http(s) links are clickable.
 */
export function RichText({ text, className = '', keepLines = false }: { text: string; className?: string; /** Keep the line breaks inside a paragraph (command outputs). */ keepLines?: boolean }) {
  const json = parseJson(text);
  return (
    <div data-testid="rich-text" className={`min-w-0 space-y-2.5 break-words text-[13.5px] leading-relaxed text-text ${keepLines ? '[&_p]:whitespace-pre-wrap' : ''} ${className}`}>
      {json !== undefined ? <JsonValue value={json} depth={0} /> : renderBlocks(parseBlocks(text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text, keepLines))}
      {text.length > MAX_CHARS && <p className="text-xs text-warning">{tr('Only the first {n} characters are shown.', { n: MAX_CHARS.toLocaleString(locale()) })}</p>}
    </div>
  );
}

const MAX_CHARS = 200_000;

function parseJson(text: string): unknown {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

// ------------------------------------------------------------------------------------- Markdown

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: { text: string; depth: number }[] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' };

const LIST_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/** Splits Markdown into blocks. Lenient: anything not recognised is a paragraph. */
export function parseBlocks(text: string, keepLines = false): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { out.push({ kind: 'heading', level: h[1].length, text: h[2].replace(/\s+#+\s*$/, '') }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ kind: 'rule' }); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push({ kind: 'table', head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }
    const li = LIST_RE.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items: { text: string; depth: number }[] = [];
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i]);
        if (m) { items.push({ text: m[3], depth: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)) }); i++; continue; }
        // A wrapped line continues the previous item.
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1].text += ` ${lines[i].trim()}`; i++; continue; }
        break;
      }
      out.push({ kind: 'list', ordered, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6})\s|^\s*```|^\s*>|^\s*\|.*\|\s*$/.test(lines[i]) && !LIST_RE.test(lines[i])) para.push(lines[i++].trim());
    // A line that only looks like the start of another block (a lone "| a |") stays as text.
    if (para.length) out.push({ kind: 'paragraph', text: para.join(keepLines ? '\n' : ' ') });
    else { out.push({ kind: 'paragraph', text: line.trim() }); i++; }
  }
  return out;
}

const HEADING = ['text-[17px] font-semibold', 'text-[15.5px] font-semibold', 'text-[14.5px] font-semibold', 'text-[13.5px] font-semibold', 'text-[13px] font-semibold', 'text-[13px] font-semibold text-muted'];

function renderBlocks(blocks: Block[]): ReactNode {
  return blocks.map((b, i) => {
    switch (b.kind) {
      case 'heading': {
        const cls = `${HEADING[b.level - 1]} ${i ? 'pt-1.5' : ''} leading-snug`;
        return <p key={i} role="heading" aria-level={Math.min(6, b.level + 2)} className={cls}><Inline text={b.text} /></p>;
      }
      case 'paragraph': return <p key={i}><Inline text={b.text} /></p>;
      case 'rule': return <hr key={i} className="border-border" />;
      case 'quote': return <blockquote key={i} className="border-l-2 border-border-strong pl-3 text-muted"><Inline text={b.text} /></blockquote>;
      case 'code': return <pre key={i} tabIndex={0} className="max-h-[320px] overflow-auto rounded-md bg-surface-2 p-2.5 font-mono text-[12px] leading-relaxed">{b.text}</pre>;
      case 'table': return (
        <div key={i} className="relative overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-[12.5px]">
            <thead className="bg-surface-2 text-xs text-muted"><tr>{b.head.map((c, j) => <th key={j} scope="col" className="px-2.5 py-1.5 font-semibold"><Inline text={c} /></th>)}</tr></thead>
            <tbody className="divide-y divide-border">{b.rows.map((r, j) => <tr key={j}>{b.head.map((_, k) => <td key={k} className="px-2.5 py-1.5 align-top"><Inline text={r[k] ?? ''} /></td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={i} className={`space-y-1 pl-5 ${b.ordered ? 'list-decimal' : 'list-disc'}`}>
            {b.items.map((it, j) => <li key={j} style={it.depth ? { marginLeft: `${it.depth * 1.1}rem` } : undefined}><Inline text={it.text} /></li>)}
          </Tag>
        );
      }
    }
  });
}

// `code`, **bold**, *italic* / _italic_, [text](http...) and bare http(s) URLs.
const INLINE_RE = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s)]+)/g;
const SAFE_URL = /^https?:\/\/[^\s]+$/i;

export function Inline({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    if (m[1] !== undefined) parts.push(<code key={k++} className="rounded bg-surface-2 px-1 py-px font-mono text-[0.9em]">{m[1]}</code>);
    else if (m[2] !== undefined || m[3] !== undefined) parts.push(<strong key={k++} className="font-semibold">{m[2] ?? m[3]}</strong>);
    else if (m[4] !== undefined || m[5] !== undefined) parts.push(<em key={k++}>{m[4] ?? m[5]}</em>);
    else if (m[6] !== undefined) parts.push(SAFE_URL.test(m[7]) ? <a key={k++} href={m[7]} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">{m[6]}</a> : <Fragment key={k++}>{m[6]} ({m[7]})</Fragment>);
    else if (m[8] !== undefined) parts.push(<a key={k++} href={m[8]} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-primary underline-offset-2 hover:underline">{m[8]}</a>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

// ------------------------------------------------------------------------------------- JSON

const label = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

function JsonValue({ value, depth }: { value: unknown; depth: number }): ReactNode {
  if (value === null || value === undefined) return <span className="text-faint">{tr('none')}</span>;
  if (typeof value === 'string') return value.includes('\n') || value.length > 120 ? <div className="space-y-2">{renderBlocks(parseBlocks(value))}</div> : <Inline text={value} />;
  if (typeof value === 'number' || typeof value === 'boolean') return <span className="tabular-nums">{value === true ? tr('yes') : value === false ? tr('no') : String(value)}</span>;
  if (depth > 4) return <code className="font-mono text-xs">{JSON.stringify(value).slice(0, 300)}</code>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-faint">{tr('none')}</span>;
    return <ul className="list-disc space-y-1.5 pl-5">{value.slice(0, 200).map((v, i) => <li key={i}><JsonValue value={v} depth={depth + 1} /></li>)}</ul>;
  }
  const entries = Object.entries(value as Record<string, unknown>).slice(0, 100);
  return (
    <dl className={`space-y-1.5 ${depth ? 'border-l border-border pl-3' : ''}`}>
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs font-semibold text-muted">{label(k)}</dt>
          <dd className="mt-0.5"><JsonValue value={v} depth={depth + 1} /></dd>
        </div>
      ))}
    </dl>
  );
}
