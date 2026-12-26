// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Matching a criterion an agent reports with the criterion of the task. Agents copy the text but
// often change its typography (seen live: a reviewer wrote "L’absence" for "L'absence", and its two
// criteria were read as not assessed). Only typography is ignored, never a word.
const QUOTES = /[‘’‚‛ʼ`´′]/g;
const DOUBLE = /[“”„‟«»″]/g;
const DASHES = /[‐-―−]/g;

/** The form of a criterion used to compare it (case, quotes, dashes, spaces and a final period ignored). */
export function criterionKey(text) {
  return String(text ?? '').normalize('NFKC').replace(QUOTES, "'").replace(DOUBLE, '"').replace(DASHES, '-')
    .replace(/\s+/g, ' ').trim().replace(/[.;:]+$/, '').trim().toLowerCase();
}

/**
 * The reported entry for criterion i of `criteria`: the same text up to typography; else, with
 * numbered, the one entry that carries its number (n, from 1, as the mission listed the criteria:
 * only for a list the agent was given); else the entry at the same position, unless that entry is
 * another criterion of the task. With sameCount, that last one only when the agent reported as many
 * criteria as the task has (a review, which had no fallback).
 */
export function reportedFor(reported, criteria, i, { sameCount = false, numbered = false } = {}) {
  const list = Array.isArray(reported) ? reported.filter((x) => x && typeof x === 'object') : [];
  const keys = criteria.map(criterionKey);
  const same = list.find((x) => criterionKey(x.criterion) === keys[i]);
  if (same) return same;
  if (numbered) {
    const mine = list.filter((x) => Number(x.n) === i + 1);
    if (mine.length === 1 && !keys.includes(criterionKey(mine[0].criterion))) return mine[0];
  }
  const at = !sameCount || list.length === criteria.length ? list[i] : undefined;
  return at && !keys.includes(criterionKey(at.criterion)) ? at : undefined;
}
