// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The CLA check of the repository (.github/scripts/cla.cjs, run by .github/workflows/cla.yml),
// against an in-memory fake of the GitHub API: who has to sign, how a signature is recorded, what
// does not count as one, the commit status and the single comment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const cla = require('../../.github/scripts/cla.cjs');
const { SIGN_TEXT } = cla;

const MAINTAINER = { id: 1, login: 'zepekegno224' };
const ALICE = { id: 101, login: 'alice' };
const BOB = { id: 102, login: 'bob' };

function fakeGitHub({ commits, signed = [], branch = true, conflictOnce = false, concurrent = null }) {
  const state = { file: branch ? { signedContributors: signed } : null, sha: 1, statuses: [], comments: [], writes: 0, conflict: conflictOnce };
  const encode = () => ({ content: Buffer.from(JSON.stringify(state.file)).toString('base64'), sha: `sha-${state.sha}` });
  const rest = {
    pulls: {
      listCommits: async () => ({ data: commits }),
      get: async ({ pull_number }) => ({ data: { number: pull_number, state: 'open', head: { sha: 'head-sha' } } }),
    },
    repos: {
      getContent: async () => { if (!state.file) throw Object.assign(new Error('Not Found'), { status: 404 }); return { data: encode() }; },
      createOrUpdateFileContents: async ({ content, sha }) => {
        if (state.conflict) { state.conflict = false; if (concurrent) { state.file.signedContributors.push(concurrent); state.sha++; } throw Object.assign(new Error('conflict'), { status: 409 }); }
        if (state.file && sha !== `sha-${state.sha}`) throw Object.assign(new Error('conflict'), { status: 409 });
        state.file = JSON.parse(Buffer.from(content, 'base64').toString('utf8')); state.sha++; state.writes++;
        return { data: {} };
      },
      createCommitStatus: async (s) => { state.statuses.push(s); return { data: {} }; },
    },
    issues: {
      listComments: async () => ({ data: state.comments }),
      createComment: async ({ body }) => { state.comments.push({ id: state.comments.length + 1, body, user: { type: 'Bot' } }); return { data: {} }; },
      updateComment: async ({ comment_id, body }) => { state.comments.find((c) => c.id === comment_id).body = body; return { data: {} }; },
    },
  };
  const github = { rest, paginate: async (fn, args) => (await fn(args)).data };
  return { github, state };
}

const commit = (user, name = user?.login) => ({ author: user, commit: { author: { name } } });
const prContext = (number = 7) => ({ eventName: 'pull_request_target', repo: { owner: 'zepekegno224', repo: 'kelvyron' }, serverUrl: 'https://github.com',
  payload: { pull_request: { number, state: 'open', head: { sha: 'head-sha' } }, repository: { id: 9 } } });
const commentContext = (user, body, number = 7) => ({ eventName: 'issue_comment', repo: { owner: 'zepekegno224', repo: 'kelvyron' }, serverUrl: 'https://github.com',
  payload: { issue: { number, pull_request: {} }, comment: { id: 555, body, user, created_at: '2026-12-15T10:00:00Z' }, repository: { id: 9 } } });

test('the maintainer and bots pass without signing; no comment is posted', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(MAINTAINER), commit({ id: 2, login: 'dependabot[bot]' })] });
  const r = await cla({ github, context: prContext() });
  assert.equal(r.ok, true);
  assert.deepEqual(state.statuses.map((s) => [s.state, s.context, s.sha]), [['success', 'CLA', 'head-sha']]);
  assert.equal(state.comments.length, 0);
});

test('an author who has not signed fails the status, and one comment says who and how', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE), commit(MAINTAINER), commit(ALICE)] });
  const r = await cla({ github, context: prContext() });
  assert.deepEqual(r.missing, ['alice']);
  assert.equal(state.statuses[0].state, 'failure');
  assert.equal(state.comments.length, 1);
  assert.match(state.comments[0].body, /@alice/);
  assert.ok(state.comments[0].body.includes(SIGN_TEXT));
  await cla({ github, context: prContext() });
  assert.equal(state.comments.length, 1, 'the comment is updated, not posted again');
});

test('the exact sentence from an author records the signature and turns the status green', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE)] });
  await cla({ github, context: prContext() });
  const r = await cla({ github, context: commentContext(ALICE, `  ${SIGN_TEXT}\n`) });
  assert.equal(r.ok, true); assert.equal(r.added, 'alice');
  assert.deepEqual(state.file.signedContributors, [{ name: 'alice', id: 101, comment_id: 555, created_at: '2026-12-15T10:00:00Z', repoId: 9, pullRequestNo: 7 }]);
  assert.equal(state.statuses.at(-1).state, 'success');
  assert.match(state.comments[0].body, /has signed/);
  // A signature covers later pull requests.
  const again = await cla({ github, context: prContext(8) });
  assert.equal(again.ok, true);
});

test('what does not count as a signature: another person, another sentence, a quote', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE)] });
  assert.equal((await cla({ github, context: commentContext(BOB, SIGN_TEXT) })).ok, false, 'someone who is not an author');
  assert.equal((await cla({ github, context: commentContext(ALICE, `> ${SIGN_TEXT}`) })).skipped, 'not a CLA comment');
  assert.equal((await cla({ github, context: commentContext(ALICE, `${SIGN_TEXT}, but not really`) })).skipped, 'not a CLA comment');
  assert.equal(state.writes, 0);
  assert.deepEqual(state.file.signedContributors, []);
});

test('a commit whose email is linked to no account cannot pass; recheck runs the check again', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(null, 'Someone'), commit(MAINTAINER)] });
  const r = await cla({ github, context: commentContext(MAINTAINER, 'recheck') });
  assert.equal(r.ok, false); assert.deepEqual(r.unlinked, ['Someone']);
  assert.match(state.comments[0].body, /not linked to a GitHub account \(Someone\)/);
});

test('a signature written by another pull request at the same moment is kept (read again, retry once)', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE)], conflictOnce: true, concurrent: { name: 'bob', id: 102 } });
  const r = await cla({ github, context: commentContext(ALICE, SIGN_TEXT) });
  assert.equal(r.ok, true);
  assert.deepEqual(state.file.signedContributors.map((s) => s.name), ['bob', 'alice']);
});

test('the first signature creates the file when the branch has none yet', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE)], branch: false });
  const r = await cla({ github, context: commentContext(ALICE, SIGN_TEXT) });
  assert.equal(r.ok, true);
  assert.equal(state.file.signedContributors[0].name, 'alice');
});

test('comments on issues and closed pull requests are ignored', async () => {
  const { github, state } = fakeGitHub({ commits: [commit(ALICE)] });
  const issue = commentContext(ALICE, SIGN_TEXT); delete issue.payload.issue.pull_request;
  assert.equal((await cla({ github, context: issue })).skipped, 'not a pull request');
  const closed = prContext(); closed.payload.pull_request.state = 'closed';
  assert.equal((await cla({ github, context: closed })).skipped, 'pull request not open');
  assert.equal(state.statuses.length, 0);
});

test('the workflow runs the base branch copy of the check with pinned actions, and never the pull request code', () => {
  const wf = readFileSync(new URL('../../.github/workflows/cla.yml', import.meta.url), 'utf8');
  const steps = wf.match(/^\s*- uses: \S+/gm);
  assert.equal(steps.length, 2);
  for (const uses of steps) assert.match(uses, /@[0-9a-f]{40}$/, uses);
  assert.ok(!/ref:\s*\$\{\{\s*github\.event\.pull_request/.test(wf), 'no checkout of the pull request head');
  assert.match(wf, /sparse-checkout: \.github\/scripts/);
  assert.match(wf, /persist-credentials: false/);
  assert.ok(wf.includes(`github.event.comment.body == '${SIGN_TEXT}'`), 'the workflow filter and the script use the same sentence');
});
