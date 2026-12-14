// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Cycle 2.14 (audit A413-03): the frontend visibleText marks exactly the characters the backend
// terminal filter treats as unsafe. Invisible characters are built with String.fromCodePoint so that
// this file contains none of them.
import { describe, expect, it } from 'vitest';
import { visibleText } from '../src/utils/visible';
// @ts-expect-error The backend module is plain JavaScript without type declarations.
import { TERMINAL_UNSAFE } from '../../runtime/core/util/terminal.mjs';

const ch = (...cps: number[]) => String.fromCodePoint(...cps);
const mark = (cp: number) => `\\u{${cp.toString(16).toUpperCase().padStart(4, '0')}}`;

describe('A413-03: visibleText mirrors the backend unsafe set', () => {
  it('marks variation selectors, blank braille, private use, noncharacters, tags and U+1D159', () => {
    for (const cp of [0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x180b, 0x180f, 0x2800, 0xe000, 0xf8ff, 0xf0000, 0x10fffd, 0xfdd0, 0xfffe, 0xffff, 0x1fffe, 0xe0001, 0xe0041, 0x1d159, 0x0600, 0x13430, 0x1bca0, 0x17b4, 0xffa0]) {
      expect(visibleText(`a${ch(cp)}b`)).toBe(`a${mark(cp)}b`);
    }
  });

  it('marks a lone surrogate half and keeps a valid pair as one character', () => {
    expect(visibleText(`x${String.fromCharCode(0xd800)}y${String.fromCharCode(0xdfff)}z`)).toBe('x\\u{D800}y\\u{DFFF}z');
    expect(visibleText('ok \u{1f680}')).toBe('ok \u{1f680}');
  });

  it('keeps tab, newline and ordinary text', () => {
    expect(visibleText('line 1\n\tline 2 café 中 \u{1f600}')).toBe('line 1\n\tline 2 café 中 \u{1f600}');
  });

  it('agrees with the backend TERMINAL_UNSAFE on every code point', () => {
    const backend = new RegExp((TERMINAL_UNSAFE as RegExp).source, TERMINAL_UNSAFE.flags.replace('g', ''));
    const diff: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const s = cp >= 0xd800 && cp <= 0xdfff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
      const front = visibleText(s) !== s;
      if (front !== backend.test(s)) diff.push(cp.toString(16));
      if (diff.length > 20) break;
    }
    expect(diff).toEqual([]);
  });
});
