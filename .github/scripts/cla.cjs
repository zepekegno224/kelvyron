// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
//
// Contributor License Agreement check (CLA.md), run by .github/workflows/cla.yml through
// actions/github-script. It replaces CLA Assistant Lite (contributor-assistant/github-action,
// archived in 2026) and keeps its storage: signatures/cla.json on the "cla-signatures" branch.
//
// On a pull request, every author of its commits must be on the allowlist or have signed. A
// contributor signs by posting, on the pull request, a comment that is exactly SIGN_TEXT; the
// signature (GitHub account and id, comment, date, pull request) is added to the file. The result
// is a commit status named "CLA" on the head commit of the pull request, and one comment that says
// who still has to sign. Nothing from the pull request is checked out or run: the workflow runs
// this file from the base branch, and the only pull request data used are commit authors and
// comment texts, compared as plain strings.

'use strict';

const SIGN_TEXT = 'I have read the CLA Document and I hereby sign the CLA';
const RECHECK = 'recheck';
const ALLOWLIST = ['zepekegno224', 'dependabot[bot]', 'github-actions[bot]'];
const BRANCH = 'cla-signatures';
const FILE = 'signatures/cla.json';
const CONTEXT = 'CLA';
const MARKER = '<!-- kelvyron-cla -->';

/** Authors of the pull request commits: GitHub accounts, and commits whose author email is linked to none. */
async function authorsOf(github, repo, number) {
  const commits = await github.paginate(github.rest.pulls.listCommits, { ...repo, pull_number: number, per_page: 100 });
  const accounts = new Map();
  const unlinked = new Set();
  for (const c of commits) {
    if (c.author && typeof c.author.login === 'string' && Number.isInteger(c.author.id)) accounts.set(c.author.id, { id: c.author.id, login: c.author.login });
    else unlinked.add(String(c.commit?.author?.name ?? 'unknown author'));
  }
  return { accounts: [...accounts.values()], unlinked: [...unlinked] };
}

async function readSignatures(github, repo) {
  let res;
  try {
    res = await github.rest.repos.getContent({ ...repo, path: FILE, ref: BRANCH });
  } catch (e) {
    if (e.status !== 404) throw e;
    return { signed: [], sha: null };
  }
  const doc = JSON.parse(Buffer.from(res.data.content, 'base64').toString('utf8'));
  if (!doc || !Array.isArray(doc.signedContributors)) throw new Error(`${FILE} on ${BRANCH} has no signedContributors list.`);
  return { signed: doc.signedContributors, sha: res.data.sha };
}

async function writeSignatures(github, repo, signed, sha, message) {
  const content = Buffer.from(`${JSON.stringify({ signedContributors: signed }, null, 2)}\n`).toString('base64');
  await github.rest.repos.createOrUpdateFileContents({ ...repo, path: FILE, branch: BRANCH, message, content, ...(sha ? { sha } : {}) });
}

/** One comment per pull request, updated in place; created only when someone has to sign. */
async function upsertComment(github, repo, number, body, create) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: number, per_page: 100 });
  const mine = comments.find((c) => c.user?.type === 'Bot' && typeof c.body === 'string' && c.body.startsWith(MARKER));
  if (mine) { if (mine.body !== body) await github.rest.issues.updateComment({ ...repo, comment_id: mine.id, body }); }
  else if (create) await github.rest.issues.createComment({ ...repo, issue_number: number, body });
}

function report({ docUrl, missing, unlinked }) {
  if (!missing.length && !unlinked.length) return `${MARKER}\nEvery author of this pull request has signed the [Contributor License Agreement](${docUrl}). Thank you.`;
  const lines = [MARKER, `Thank you for your contribution. Before it can be merged, each author of its commits must sign the [Contributor License Agreement](${docUrl}) once, by posting this comment on this pull request:`, '', '```', SIGN_TEXT, '```', ''];
  if (missing.length) lines.push(`Still to sign: ${missing.map((a) => `@${a.login}`).join(', ')}.`);
  if (unlinked.length) lines.push(`Some commits have an author email that is not linked to a GitHub account (${unlinked.join(', ')}): add that email to your GitHub account, or amend the commits with an email of your account, then post "${RECHECK}".`);
  lines.push('', `Post "${RECHECK}" to run the check again.`);
  return lines.join('\n');
}

/**
 * Entry point (actions/github-script): `github` is an authenticated Octokit, `context` the event.
 * Returns what it decided, for the tests.
 */
module.exports = async function cla({ github, context, core }) {
  const repo = { owner: context.repo.owner, repo: context.repo.repo };
  const docUrl = `${context.serverUrl ?? 'https://github.com'}/${repo.owner}/${repo.repo}/blob/main/CLA.md`;
  let pr;
  let comment = null;
  if (context.eventName === 'pull_request_target') pr = context.payload.pull_request;
  else if (context.eventName === 'issue_comment') {
    if (!context.payload.issue?.pull_request) return { skipped: 'not a pull request' };
    comment = context.payload.comment;
    const text = String(comment?.body ?? '').trim();
    if (text !== SIGN_TEXT && text !== RECHECK) return { skipped: 'not a CLA comment' };
    pr = (await github.rest.pulls.get({ ...repo, pull_number: context.payload.issue.number })).data;
  } else return { skipped: `event ${context.eventName}` };
  if (!pr || pr.state !== 'open') return { skipped: 'pull request not open' };

  const { accounts, unlinked } = await authorsOf(github, repo, pr.number);
  let { signed, sha } = await readSignatures(github, repo);
  const allowed = (a) => ALLOWLIST.includes(a.login);
  const hasSigned = (a) => signed.some((s) => s.id === a.id);

  // A signature counts only from an author of this pull request, in a comment that is exactly the sentence.
  let added = null;
  if (comment && String(comment.body).trim() === SIGN_TEXT) {
    const author = accounts.find((a) => a.id === comment.user?.id);
    if (author && !allowed(author) && !hasSigned(author)) {
      added = { name: author.login, id: author.id, comment_id: comment.id, created_at: comment.created_at, repoId: context.payload.repository?.id ?? null, pullRequestNo: pr.number };
      for (let attempt = 0; ; attempt++) {
        try {
          await writeSignatures(github, repo, [...signed, added], sha, `@${author.login} has signed the CLA in #${pr.number}`);
          break;
        } catch (e) {
          // Another pull request signed at the same time: read the file again and retry once.
          if (attempt > 0 || (e.status !== 409 && e.status !== 422)) throw e;
          ({ signed, sha } = await readSignatures(github, repo));
          if (signed.some((s) => s.id === author.id)) break;
        }
      }
      signed = [...signed.filter((s) => s.id !== author.id), added];
    }
  }

  const missing = accounts.filter((a) => !allowed(a) && !hasSigned(a));
  const ok = !missing.length && !unlinked.length;
  const description = ok ? 'Every author has signed the CLA' : `${missing.length + unlinked.length} author(s) must sign the CLA`;
  await github.rest.repos.createCommitStatus({ ...repo, sha: pr.head.sha, state: ok ? 'success' : 'failure', context: CONTEXT, description, target_url: docUrl });
  await upsertComment(github, repo, pr.number, report({ docUrl, missing, unlinked }), !ok);
  core?.info(`${CONTEXT}: ${description}`);
  return { ok, missing: missing.map((a) => a.login), unlinked, added: added?.name ?? null };
};

module.exports.SIGN_TEXT = SIGN_TEXT;
module.exports.ALLOWLIST = ALLOWLIST;
