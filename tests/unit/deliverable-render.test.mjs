// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// A deliverable's Markdown does not repeat a list the author already wrote as a section of the
// content (seen live: "Open questions" and "Research plan" twice); the findings table stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../../company/deliverables/deliverable-store.mjs';
import { EVIDENCE_RULES } from '../../runtime/core/orchestrator/work-schema.mjs';

const doc = (content, extra = {}) => renderMarkdown({ name: 'Plan', version: 1, taskId: 'task-x', producedBy: 'agent', status: 'DRAFT',
  content: { summary: 'Summary.', content, openQuestions: ['Which segment first?'], researchPlan: ['Interview developers'], assumptions: ['One maintainer'], recommendations: ['Start small'],
    findings: [{ statement: 'Demand is unknown', level: 'UNKNOWN' }], ...extra } });
const count = (md, heading) => md.split('\n').filter((l) => new RegExp(`^#{1,6}[^\\n]*${heading}`, 'i').test(l)).length;

test('a list already written as a section of the content is not added again', () => {
  const md = doc('## Plan\nText.\n\n## Open questions\n- Which segment first?\n\n### Research plan\n1. Interview developers');
  assert.equal(count(md, 'open questions'), 1);
  assert.equal(count(md, 'research plan'), 1);
  assert.equal(count(md, 'assumptions'), 1, 'not in the content: added');
  assert.equal(count(md, 'recommendations'), 1);
  assert.equal(count(md, 'findings and evidence'), 1, 'the evidence table is always added');
});

test('without such sections every list is added, and a mention in a paragraph is not a section', () => {
  const md = doc('## Plan\nThe open questions and the research plan are listed below.');
  for (const h of ['open questions', 'research plan', 'assumptions', 'recommendations']) assert.equal(count(md, h), 1, h);
  assert.match(md, /- Which segment first\?/);
});

test('the models are told not to repeat these lists in the content', () => {
  assert.match(EVIDENCE_RULES, /do not repeat them as sections of content/);
});
