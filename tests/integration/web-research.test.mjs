// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Web research adapter against a local HTTP server standing in for SearXNG and web pages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, cli, HUMAN } from '../helpers.mjs';
import { isPrivateAddress, htmlToText, selectExcerpt, selectExcerpts, PASSAGE_SEPARATOR, citedUrls, researchQuery } from '../../runtime/adapters/research/web-research.mjs';
import { grantMandate } from '../../runtime/core/orchestrator/autonomy.mjs';

let server, base, hits = [];
before(async () => {
  server = createServer((req, res) => {
    hits.push(req.url);
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/search') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ results: [
        { title: 'Market page', url: `${base}/market`, content: '<b>Bakery</b> market size' },
        { title: 'Elsewhere', url: 'http://localhost:9/other', content: 'other host' },
        { title: 'Bad scheme', url: 'ftp://x/y', content: '' },
      ] }));
    }
    if (u.pathname === '/market') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end('<html><head><title>Bakery market 2026</title><script>var secret=1</script></head><body><nav>menu</nav><p>Intro text.</p><p>The regional bakery market grew 4% in 2025 according to the survey.</p></body></html>'); }
    if (u.pathname === '/redirect-same') { res.statusCode = 302; res.setHeader('location', '/market'); return res.end(); }
    if (u.pathname === '/redirect-other') { res.statusCode = 302; res.setHeader('location', 'http://localhost:9/x'); return res.end(); }
    if (u.pathname === '/binary') { res.setHeader('content-type', 'application/octet-stream'); return res.end(Buffer.alloc(10)); }
    if (u.pathname === '/big') { res.setHeader('content-type', 'text/plain'); return res.end('a'.repeat(3 * 1024 * 1024)); }
    if (u.pathname === '/slow') { setTimeout(() => { res.setHeader('content-type', 'text/plain'); res.end('late'); }, 3000); return; }
    res.statusCode = 404; res.end('no');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); server.close(); });

function setup(overrides = {}) {
  const t = tempDir();
  const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { research: { searchProvider: 'searxng', searxngUrl: base, timeoutMs: 1000 }, security: { allowPrivateResearchHosts: true }, ...overrides });
  return { ...t, rt };
}

test('helpers: private address detection, HTML extraction, excerpt selection', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
  const h = htmlToText('<title>T &amp; U</title><style>x{}</style><p>Hello&nbsp;world</p><script>bad()</script>');
  assert.equal(h.title, 'T & U'); assert.match(h.text, /Hello world/); assert.doesNotMatch(h.text, /bad|x\{\}/);
  const text = 'filler '.repeat(400) + 'the bakery market grew' + ' tail'.repeat(50);
  assert.match(selectExcerpt(text, 'bakery market'), /bakery market grew/);
  // Seen live (nodejs.org): the navigation and the table of contents name every term; the excerpt
  // must come from the prose that explains them.
  const page = `<html><head><title>Test runner</title></head><body><nav><ul>${['Assert', 'Buffer', 'Mocking', 'Coverage', 'Test runner'].map((x) => `<li>${x}</li>`).join('')}</ul></nav>
    <main><div id="toc"><ul><li>Test runner</li><li>Mocking</li><li>Collecting code coverage</li><li>Timers</li></ul></div>
    <p>${'Unrelated introduction about the documentation and its stability index. '.repeat(20)}</p>
    <p>The node:test module supports mocking during testing via a top-level mock object, and code coverage is collected when the test runner is started with the coverage flag.</p></main>
    <footer>Mocking Coverage Test runner links</footer></body></html>`;
  const parsed = htmlToText(page);
  assert.doesNotMatch(parsed.text, /Buffer|links/, 'navigation and footer are dropped');
  assert.match(selectExcerpt(parsed.text, 'test runner mocking coverage', 300), /supports mocking during testing/);
});

test('web requests are EXTERNAL: refused without approval, allowed per host after approval', async () => {
  const s = setup();
  try {
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/market`), /research\.web denied/);
    assert.equal(hits.length, 0, 'no request left before approval');
    s.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); grantAll(s.rt);
    const src = await s.rt.webResearch.fetchSource(`${base}/market`, { query: 'bakery market growth' });
    assert.equal(src.title, 'Bakery market 2026');
    assert.match(src.excerpt, /grew 4% in 2025/); assert.doesNotMatch(src.excerpt, /secret/);
    assert.equal(src.retrieval, 'automatic'); assert.match(src.limitations, /not reviewed by a human/); assert.match(src.contentSha256, /^[0-9a-f]{64}$/);
    assert.ok(s.rt.audit.verify().valid);
  } finally { s.cleanup(); }
});

test('private hosts are refused by default even with approval', async () => {
  const t = tempDir();
  try {
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []), { research: { searchProvider: 'searxng', searxngUrl: base } });
    rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); grantAll(rt);
    await assert.rejects(rt.webResearch.fetchSource(`${base}/market`), /private or local address/);
    rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); grantAll(rt);
    await assert.rejects(rt.webResearch.fetchSource('file:///etc/passwd'), /only http and https|denied|Only http/i);
  } finally { t.cleanup(); }
});

test('search returns leads, not sources; filters bad schemes', async () => {
  const s = setup({ security: { allowPrivateResearchHosts: true, preAuthorized: ['research.web'] } });
  try {
    const r = await s.rt.webResearch.search('bakery market');
    assert.equal(r.provider, 'searxng'); assert.equal(r.results.length, 2);
    assert.equal(r.results[0].snippet, 'Bakery market size');
    assert.equal(s.rt.sources.list().length, 0);
  } finally { s.cleanup(); }
});

test('redirects, content type, size and timeout limits', async () => {
  const s = setup({ security: { allowPrivateResearchHosts: true, preAuthorized: ['research.web'] } });
  try {
    assert.equal((await s.rt.webResearch.fetchSource(`${base}/redirect-same`)).url, `${base}/market`);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/redirect-other`), /Redirect to another host/);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/binary`), /Unsupported content type/);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/big`), /larger than/);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/slow`), /timed out/);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/missing`), /HTTP 404/);
  } finally { s.cleanup(); }
});

test('research task gathers web sources before the AI call, only from allowed hosts', async () => {
  const s = setup();
  try {
    const a = s.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); s.rt.approvals.grant(a.id, { approver: HUMAN, maxUses: 5 });
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const task = s.rt.tasks.create({ title: 'Bakery market', objective: 'Size the regional bakery market', type: 'research', acceptanceCriteria: ['market size estimated'] });
    const report = await s.rt.orchestrator.gatherWebSources(task, 'human');
    assert.equal(report.searched, true);
    assert.equal(report.fetched.length, 1);
    assert.deepEqual(report.needsApproval, ['localhost']);
    assert.equal(s.rt.tasks.get(task.id).webResearch.fetched[0], report.fetched[0]);
  } finally { s.cleanup(); }
});

// A research task of a run the person gave the autonomy mandate: the hosts are covered by grants
// derived from the mandate, one per host and use, bound to that task. Without the mandate, or once it
// is revoked, nothing is contacted and the hosts are listed for a person.
async function researchTaskInRun(s, { mandate, urls = [`${base}/market`] }) {
  await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
  const run = s.rt.workflows.start('project-discovery', { objective: 'Size the regional bakery market', mode: 'GENERIC_MODE' });
  const m = mandate ? grantMandate(s.rt, run.id, { approver: HUMAN }) : null;
  // The page the approved plan names for this task (its research hints).
  const task = s.rt.tasks.create({ title: `Bakery market ${run.id}`, objective: 'Size the regional bakery market', type: 'research', acceptanceCriteria: ['market size estimated'], workflowRunId: run.id, inputs: { research: { urls } } });
  assert.equal(s.rt.tasks.get(task.id).workflowRunId, run.id);
  return { run, m, task };
}

test('with the autonomy mandate, a research task searches and reads pages without asking: one derived grant per host and use, bound to the task', async () => {
  const s = setup();
  try {
    const { run, m, task } = await researchTaskInRun(s, { mandate: true });
    const before = hits.length;
    const report = await s.rt.orchestrator.gatherWebSources(task, 'orchestrator');
    assert.equal(report.searched, true);
    assert.equal(report.fetched.length, 1, 'the market page was read');
    // The page the plan names and the search service are covered; the other result host is not named
    // by the plan, so it waits for a person (seen live: a page of another site than the plan decided).
    assert.deepEqual(report.needsApproval, ['localhost']);
    assert.deepEqual(report.notInPlan, ['localhost']);
    assert.deepEqual(report.coveredByMandate, ['127.0.0.1', '127.0.0.1'], 'the page the plan names, then the search host');
    assert.ok(hits.slice(before).some((h) => h.startsWith('/search')) && hits.slice(before).includes('/market'));
    const derived = s.rt.approvals.list().filter((a) => a.action === 'research.web');
    assert.equal(derived.length, 2, 'nothing derived for the host outside the plan');
    for (const a of derived) {
      assert.equal(a.approver.derivedFrom, m.id); assert.equal(a.approver.name, HUMAN.name); assert.equal(a.approver.decidedBy, undefined);
      assert.equal(a.context.taskId, task.id); assert.equal(a.maxUses, 1);
      assert.ok(Date.parse(a.expiresAt) - Date.now() <= 30 * 60000);
    }
    assert.equal(derived.filter((a) => a.uses === 1).length, 2, 'every grant was spent');
    assert.ok(!hits.slice(before).some((h) => /localhost/.test(h)), 'the host outside the plan was not contacted');
    assert.equal(s.rt.approvals.list({ status: 'PENDING' }).length, 0, 'nothing was asked');
    const audited = s.rt.audit.read({ type: 'approval.derived' }).filter((e) => (e.data ?? e.details ?? e.payload)?.action === 'research.web');
    assert.equal(audited.length, 2);
    for (const e of audited) assert.equal((e.data ?? e.details ?? e.payload).runId, run.id);
    // A grant bound to this task cannot be used outside it (a direct fetch, another task).
    const left = s.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1', context: { taskId: task.id }, requestedBy: 'orchestrator' });
    s.rt.approvals.grantDerived(left.id, { parentId: m.id, runId: run.id });
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/market`), /research\.web denied/);
    await assert.rejects(s.rt.webResearch.fetchSource(`${base}/market`, { context: { taskId: 'task-other' } }), /research\.web denied/);
    assert.ok(s.rt.audit.verify().valid);
  } finally { s.cleanup(); }
});

test('without the mandate, or once it is revoked, a research task of a run contacts nothing and lists the hosts for a person', async () => {
  const s = setup();
  try {
    const plain = await researchTaskInRun(s, { mandate: false, urls: [] });
    const before = hits.length;
    const r1 = await s.rt.orchestrator.gatherWebSources(plain.task, 'orchestrator');
    assert.equal(r1.searched, false); assert.deepEqual(r1.needsApproval, ['127.0.0.1']); assert.equal(r1.coveredByMandate, undefined);
    const revoked = await researchTaskInRun(s, { mandate: true, urls: [] });
    s.rt.approvals.decide(revoked.m.id, 'REVOKED', { approver: HUMAN, reason: 'taken back' });
    const r2 = await s.rt.orchestrator.gatherWebSources(revoked.task, 'orchestrator');
    assert.equal(r2.searched, false); assert.deepEqual(r2.needsApproval, ['127.0.0.1']);
    assert.equal(hits.length, before, 'no request left');
    assert.equal(s.rt.approvals.list().filter((a) => a.action === 'research.web').length, 0, 'nothing derived');
  } finally { s.cleanup(); }
});

test('the sites the plan names: the pages of its tasks and the links in their objectives, a subdomain included', async () => {
  const s = setup();
  try {
    const { run } = await researchTaskInRun(s, { mandate: true, urls: ['https://www.nodejs.org/api/cli.html'] });
    s.rt.tasks.create({ title: 'Other', objective: 'Read https://docs.example.org/guide first', type: 'analysis', acceptanceCriteria: ['read'], workflowRunId: run.id });
    assert.deepEqual([...s.rt.orchestrator.plannedHosts(run.id)].sort(), ['docs.example.org', 'nodejs.org']);
  } finally { s.cleanup(); }
});

test('the mandate does not lift the refusal of private addresses', async () => {
  const s = setup({ security: {} });
  try {
    const { task } = await researchTaskInRun(s, { mandate: true });
    const before = hits.length;
    const report = await s.rt.orchestrator.gatherWebSources(task, 'orchestrator');
    assert.equal(report.searched, false);
    assert.match(report.errors.join(' '), /private or local address/);
    assert.equal(hits.length, before);
  } finally { s.cleanup(); }
});

test('helpers: a long page keeps its best passages, apart and in page order', () => {
  const filler = (n) => Array.from({ length: n }, (_, i) => `Unrelated paragraph ${i} about installation, history of the project and other topics of the manual.`).join('\n');
  const page = [filler(30), 'Collecting code coverage: start Node.js with --experimental-test-coverage to collect coverage.',
    filler(30), 'Coverage thresholds: --test-coverage-lines sets the minimum line coverage, and coverage fails below it.',
    filler(30), 'Coverage reporters: the lcov reporter writes coverage in the lcov format.', filler(30)].join('\n');
  const one = selectExcerpt(page, 'coverage thresholds reporters lcov', 400);
  assert.equal(one.includes(PASSAGE_SEPARATOR), false);
  const three = selectExcerpts(page, 'coverage thresholds reporters lcov', { size: 400, count: 3 });
  const parts = three.split(PASSAGE_SEPARATOR);
  assert.equal(parts.length, 3);
  assert.match(parts[0], /experimental-test-coverage/); assert.match(parts[1], /test-coverage-lines/); assert.match(parts[2], /lcov reporter/);
  // Passages without any query term are not added; a short page stays one passage.
  assert.equal(selectExcerpts(page, 'experimental', { size: 400, count: 3 }).split(PASSAGE_SEPARATOR).length, 1);
  assert.equal(selectExcerpts('short page about coverage', 'coverage', { size: 400, count: 3 }), 'short page about coverage');
  assert.equal(selectExcerpts(page, '', { size: 100 }), page.slice(0, 100));
  assert.equal(htmlToText('<p>branchCoverage &#x3C;number&#x3E; and &#60;x&#62; then &#xD800; &#99999999;</p>').text, 'branchCoverage <number> and <x> then &#xD800; &#99999999;');
});

test('helpers: on a long reference page, a rare option outweighs the words found everywhere, and the sections of the options named are kept', () => {
  // Seen live on the Node.js CLI reference: the --watch section was never kept; windows full of
  // "Node.js", "option" and "mode" (on every section of the page) won, and the --watch window
  // overlapped the --watch-path one just after it.
  const option = (name, i) => `--${name} #\nAdded in: v20.${i}.0\nStability: 2 - Stable\nThis Node.js CLI option sets the ${name} mode of the Node.js process when Node.js starts.\nUse this option with other options of the Node.js command line, as for every option mode.${i % 50 === 0 ? '\nThis flag cannot be combined with --check , --eval , --watch , --watch-path or --interactive .' : ''}`;
  const before = Array.from({ length: 120 }, (_, i) => option(`opt-${i}`, i));
  const after = Array.from({ length: 120 }, (_, i) => option(`late-${i}`, i));
  const watch = '--watch #\nAdded in: v18.11.0, v16.19.0\nHistory\nVersion Changes\nv22.0.0, v20.13.0\nWatch mode is now stable.\nStarts Node.js in watch mode.\nWhen in watch mode, changes in the watched files cause the Node.js process to restart.\nBy default, watch mode will watch the entry point and any required or imported module.\nUse --watch-path to specify what paths to watch. This flag cannot be combined with --check , --eval , --interactive , or the REPL.';
  const watchPath = '--watch-path #\nAdded in: v18.11.0, v16.19.0\nStarts Node.js in watch mode and specifies what paths to watch.\nWhen in watch mode, changes in the watched paths cause the Node.js process to restart.\nThis will turn off watching of required or imported modules, even when used in combination with --watch .';
  const page = [...before, watch, watchPath, ...after].join('\n');
  for (const query of ['Node.js CLI --watch-path option watch mode stability Consultez la section officielle `--watch` de la Command-line API', 'Node.js documentation --watch --watch-path']) {
    const excerpt = selectExcerpts(page, query, { size: 1200, count: 3 });
    for (const fact of ['Watch mode is now stable.', 'Starts Node.js in watch mode.', 'Use --watch-path to specify what paths to watch.', 'specifies what paths to watch', 'even when used in combination with --watch']) assert.ok(excerpt.includes(fact), `${query}: ${fact}`);
    assert.equal(excerpt.split('Starts Node.js in watch mode.').length, 2, 'passages do not overlap');
  }
  // One passage for --watch-path alone: its own section, not the --watch one before it.
  const only = selectExcerpts(page, '--watch-path', { size: 1200, count: 1 });
  assert.ok(only.includes('specifies what paths to watch'), only.slice(0, 60));
});

test('helpers: addresses a task cites, and a short search query from its technical terms', () => {
  assert.deepEqual(citedUrls('Selon https://nodejs.org/en/about/previous-releases, puis (https://nodejs.org/api/test.html). Encore https://nodejs.org/api/test.html; ftp://x/y'), ['https://nodejs.org/en/about/previous-releases', 'https://nodejs.org/api/test.html']);
  assert.deepEqual(citedUrls('a https://a.example/1 b https://b.example/2', 1), ['https://a.example/1']);
  const forRun = ' (for: Rédiger une note sur la couverture de code du lanceur de tests intégré de Node.js (node --test), appuyée sur la documentation officielle de Node.js.)';
  assert.equal(researchQuery({ title: 'Délimiter les pages officielles et établir la LTS', objective: `Lister les pages de nodejs.org pour node --test, selon https://nodejs.org/en/about/previous-releases.${forRun}` }), 'site:nodejs.org node --test Node.js');
  assert.equal(researchQuery({ title: 'Collecter les informations de couverture', objective: `Relever les options.${forRun}` }), 'Node.js node --test');
  assert.equal(researchQuery({ title: 'Compare', objective: 'Use `vitest --coverage` and `c8`, see docs.example.org and other.example.com' }), 'vitest --coverage c8');
  assert.equal(researchQuery({ title: 'Size the regional bakery market', objective: 'Size the regional bakery market in 2026' }), 'Size the regional bakery market');
  assert.equal(researchQuery({ title: 'word '.repeat(40), objective: '' }).length <= 120, true);
  assert.ok(researchQuery({ title: 't', objective: Array.from({ length: 30 }, (_, i) => `tool${i}.js`).join(' ') }).length <= 120);
});

test('a research task reads the pages it cites first, then searches with a short query for what remains of its page budget', async () => {
  const s = setup();
  try {
    const a = s.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); s.rt.approvals.grant(a.id, { approver: HUMAN, maxUses: 10 });
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const task = s.rt.tasks.create({ title: 'Mesurer le marché de la boulangerie', objective: `Relever la taille du marché selon ${base}/market, puis compléter avec \`bakery.stats\` et d'autres sources.`, type: 'research', acceptanceCriteria: ['taille estimée'] });
    const before = hits.length;
    const report = await s.rt.orchestrator.gatherWebSources(task, 'human');
    assert.deepEqual(report.cited, [`${base}/market`]);
    assert.equal(report.query, 'bakery.stats');
    assert.equal(report.searched, true);
    const mine = hits.slice(before);
    assert.equal(mine[0], '/market', 'the cited page is read before the search');
    assert.equal(new URL(mine[1], 'http://x').searchParams.get('q'), 'bakery.stats');
    assert.equal(mine.filter((h) => h === '/market').length, 1, 'a page already read is not read again from the results');
    assert.equal(report.fetched.length, 1); assert.deepEqual(report.needsApproval, ['localhost']);
    // When the cited pages use the whole budget, nothing is searched.
    const s2 = setup({ research: { searchProvider: 'searxng', searxngUrl: base, timeoutMs: 1000, maxFetchPerTask: 1 } });
    try {
      const b = s2.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); s2.rt.approvals.grant(b.id, { approver: HUMAN, maxUses: 10 });
      await s2.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
      const t2 = s2.rt.tasks.create({ title: 'Marché', objective: `Lire ${base}/market et ${base}/other`, type: 'research', acceptanceCriteria: ['x'] });
      const b2 = hits.length;
      const r2 = await s2.rt.orchestrator.gatherWebSources(t2, 'human');
      assert.deepEqual(r2.cited, [`${base}/market`]); assert.equal(r2.searched, false); assert.equal(r2.query, undefined);
      assert.deepEqual(hits.slice(b2), ['/market']);
    } finally { s2.cleanup(); }
  } finally { s.cleanup(); }
});

test('research hints from the plan: their pages first, their query for the search and the excerpt; a page read twice is one source', async () => {
  const s = setup();
  try {
    const a = s.rt.approvals.request({ action: 'research.web', target: 'host:127.0.0.1' }); s.rt.approvals.grant(a.id, { approver: HUMAN, maxUses: 20 });
    await s.rt.orchestrator.init({ mode: 'GENERIC_MODE' });
    const mk = (title) => s.rt.tasks.create({ title, objective: 'Estimer le marché régional', type: 'research', acceptanceCriteria: ['estimé'], inputs: { research: { urls: [`${base}/market`], query: 'bakery market growth' } } });
    const t1 = mk('Marché A');
    const before = hits.length;
    const r1 = await s.rt.orchestrator.gatherWebSources(t1, 'human');
    assert.deepEqual(r1.cited, [`${base}/market`]);
    assert.equal(r1.query, 'bakery market growth');
    const mine = hits.slice(before);
    assert.equal(mine[0], '/market');
    assert.equal(new URL(mine[1], 'http://x').searchParams.get('q'), 'bakery market growth');
    const src = s.rt.sources.get(r1.fetched[0]);
    assert.match(src.excerpt, /grew 4% in 2025/);
    // Another task reading the same page with the same excerpt cites the same source.
    const r2 = await s.rt.orchestrator.gatherWebSources(mk('Marché B'), 'human');
    assert.deepEqual(r2.fetched, r1.fetched);
    assert.equal(s.rt.sources.list().filter((x) => x.url === `${base}/market`).length, 1);
    assert.ok(s.rt.audit.read({ type: 'research.web.fetched' }).some((e) => JSON.stringify(e).includes('"reused":true')));
  } finally { s.cleanup(); }
});

test('CLI: research search and fetch respect approvals', () => {
  const t = tempDir();
  try {
    const env = scriptedEnv(t.dir, []);
    cli(['init', '--mode', 'GENERIC_MODE'], { cwd: t.dir, env });
    // Destinations are global-only (audit N-01): the project config cannot set them.
    const refused = cli(['config', 'set', 'research.searxngUrl', base], { cwd: t.dir, env });
    assert.notEqual(refused.code, 0); assert.match(refused.err + refused.out, /global config/);
    mkdirSync(`${t.dir}.home`, { recursive: true }); writeFileSync(join(`${t.dir}.home`, 'config.json'), JSON.stringify({ research: { searchProvider: 'searxng', searxngUrl: base } }));
    const r = cli(['research', 'fetch', `${base}/market`], { cwd: t.dir, env });
    assert.equal(r.code, 4, r.err + r.out);
    const l = cli(['research', 'list', '--json'], { cwd: t.dir, env });
    assert.match(l.out, /SearXNG/);
  } finally { t.cleanup(); }
});
