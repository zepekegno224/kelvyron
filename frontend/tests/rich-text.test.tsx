// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Readable output: what agents and the AI write is shown formatted (Markdown or JSON), never as HTML.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { RichText, parseBlocks } from '../src/components/shared/RichText';

describe('RichText', () => {
  it('formats headings, lists, tables, quotes and code', () => {
    const md = '# Plan\n\nIntro with **bold**, *italic* and `code`.\n\n1. First\n2. Second\n   continued\n\n- a\n  - nested\n\n| Name | Price |\n| --- | --- |\n| Gym A | 15 000 |\n\n> quoted\n\n```\nnpm test\n```\n\n---';
    expect(parseBlocks(md).map((b) => b.kind)).toEqual(['heading', 'paragraph', 'list', 'list', 'table', 'quote', 'code', 'rule']);
    render(<RichText text={md} />);
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeInTheDocument();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('code').tagName).toBe('CODE');
    expect(screen.getByText('Second continued')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Price' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '15 000' })).toBeInTheDocument();
    expect(screen.getByText('npm test').tagName).toBe('PRE');
  });

  it('never interprets markup and only links http(s)', () => {
    const { container } = render(<RichText text={'<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) and [docs](https://example.org/a) https://example.org/b'} />);
    expect(container.querySelector('script, img')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    const links = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['https://example.org/a', 'https://example.org/b']);
    expect(container.textContent).toContain('click (javascript:alert(1))');
    expect(container.querySelector('a')).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  });

  it('shows JSON as labelled fields and lists, with long strings as Markdown', () => {
    render(<RichText text={JSON.stringify({ summary: 'Two tasks', tasks: [{ key: 'a', dependsOn: [] }], content: '## Detail\n\n- one\n- two', ok: true })} />);
    expect(screen.getByText('Summary')).toBeInTheDocument();
    expect(screen.getByText('Depends on')).toBeInTheDocument();
    expect(screen.getByText('yes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Detail' })).toBeInTheDocument();
    expect(screen.getByText('two').tagName).toBe('LI');
  });

  it('keeps a lone line that only looks like a table', () => {
    expect(parseBlocks('| not a table |')).toEqual([{ kind: 'paragraph', text: '| not a table |' }]);
  });
});
