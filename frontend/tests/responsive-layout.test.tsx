// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Layout rules that keep content inside its panel at any width. jsdom has no layout, so these check
// the classes that do it; the widths themselves were checked in a browser at 390, 768 and 1024 px.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { DataTable } from '../src/components/shared/DataTable';
import { Mono } from '../src/components/shared/Card';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { renderApp } from './helpers';

describe('responsive layout', () => {
  it('a table whose columns do not fit scrolls inside its card at every width', () => {
    render(<DataTable caption="Rows" rows={[{ id: 'a' }]} rowKey={(r) => r.id} columns={[{ key: 'id', header: 'Id', render: (r) => r.id }]} />);
    const wrapper = screen.getByRole('table').parentElement!;
    expect(wrapper).toHaveClass('overflow-x-auto');
    expect(wrapper.className).not.toMatch(/md:overflow-x-visible/);
  });

  it('an inline command may wrap instead of running out of its panel', () => {
    const { container } = render(<p><Mono>kelvyron approval reject apr-c4d811 --reason TEXT</Mono></p>);
    const code = container.querySelector('code')!;
    expect(code.textContent).toBe('kelvyron approval reject apr-c4d811 --reason TEXT');
    // The command wraps at its spaces; a word such as an approval id is never cut at its hyphen.
    expect(code.className).not.toMatch(/whitespace-nowrap/);
    expect([...code.querySelectorAll('span')].map((w) => [w.textContent, w.className])).toContainEqual(['apr-c4d811', 'whitespace-nowrap']);
  });

  it('the journey of an objective wraps its phases on narrow cards instead of one squeezed row', async () => {
    renderApp(new DemoRuntimeAdapter(), '/objectives/run-od-0003');
    const list = (await screen.findAllByTestId('phase'))[0].closest('ol')!;
    expect(list).toHaveClass('grid-cols-2');
    expect(list.parentElement).toHaveClass('@container');
    expect(list.style.getPropertyValue('--all')).toBe('5');
    expect(list.style.getPropertyValue('--half')).toBe('3');
  });

  it('the task panel puts its properties above the content, the secondary ones folded, so the result keeps the whole width', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-plan');
    const dialog = await screen.findByRole('dialog', { name: 'Plan invoice export implementation' });
    const props = within(dialog).getByRole('complementary', { name: 'Ticket properties' });
    const result = await within(dialog).findByTestId('task-result');
    expect(props.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(props.closest('[class*="grid-cols-[minmax(0,1fr)_17rem]"]')).toBeNull();
    const more = within(props).getByTestId('more-properties');
    expect(more).not.toHaveAttribute('open');
    expect(more).toHaveTextContent('Priority');
    expect(more).toHaveTextContent('task-sd-plan');
    expect(within(props).getByText('Assignee').closest('details')).toBeNull();
  });
});

