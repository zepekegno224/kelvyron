// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir, writeTree } from '../helpers.mjs';
import { discover } from '../../runtime/discovery/discovery-engine.mjs';

const names = (p, cat) => (p.stack[cat] ?? []).map((x) => x.name);

test('empty workspace', async () => {
  const t = tempDir();
  try {
    const p = await discover(t.dir, { probeTools: false });
    assert.deepEqual(p.classification.types, ['EMPTY_WORKSPACE']);
    assert.deepEqual(p.stack, {});
    assert.equal(p.purpose.status, 'UNKNOWN');
  } finally { t.cleanup(); }
});

test('Node.js project: frameworks, tests, package manager, CI, with evidence', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, {
      'package.json': { name: 'shop-api', scripts: { test: 'vitest run' }, dependencies: { express: '^4', pg: '^8' }, devDependencies: { vitest: '^1', typescript: '^5' } },
      'package-lock.json': '{}', 'src/index.ts': 'export {}', 'src/db.ts': 'export {}', 'src/routes.ts': 'export {}',
      '.github/workflows/ci.yml': 'on: push', 'README.md': '# Shop API\n\nAn HTTP API that manages orders for small online shops and their customers.\n', '.env': 'SECRET=x',
    });
    const p = await discover(t.dir, { probeTools: false });
    assert.ok(p.classification.types.includes('SOFTWARE_PROJECT'));
    assert.equal(p.identity.name.value, 'shop-api');
    assert.deepEqual(names(p, 'frameworks'), ['Express']);
    assert.ok(names(p, 'databases').includes('PostgreSQL'));
    assert.ok(names(p, 'testFrameworks').includes('Vitest'));
    assert.deepEqual(names(p, 'packageManagers'), ['npm']);
    assert.ok(names(p, 'ci').includes('GitHub Actions'));
    assert.ok(names(p, 'languages').includes('TypeScript'));
    assert.ok(p.stack.frameworks[0].evidence[0].includes('package.json'));
    assert.match(p.purpose.value, /HTTP API/);
    assert.equal(p.secretFilesExcluded, 1);
    assert.equal(p.recommendedMode, 'PROJECT_MODE');
    assert.ok(!names(p, 'frameworks').includes('React'), 'must not invent technologies');
  } finally { t.cleanup(); }
});

test('type check script: detected on the root package only, apart from the tests', async () => {
  const detected = async (files) => {
    const t = tempDir();
    try { writeTree(t.dir, files); return await discover(t.dir, { probeTools: false }); } finally { t.cleanup(); }
  };
  const root = await detected({ 'package.json': { name: 'a', scripts: { test: 'node --test', typecheck: 'tsc --noEmit' } } });
  assert.deepEqual(names(root, 'typecheckCommands'), ['npm run typecheck']);
  assert.deepEqual(names(root, 'testCommands'), ['npm test']);
  assert.match(root.stack.typecheckCommands[0].evidence[0], /package\.json scripts\.typecheck/);
  const dashed = await detected({ 'package.json': { name: 'b', scripts: { 'type-check': 'vue-tsc' } } });
  assert.deepEqual(names(dashed, 'typecheckCommands'), ['npm run type-check']);
  const nested = await detected({ 'package.json': { name: 'c', scripts: { test: 'node --test' } }, 'packages/x/package.json': { name: 'x', scripts: { typecheck: 'tsc' } } });
  assert.deepEqual(names(nested, 'typecheckCommands'), [], 'the script of a nested package cannot run at the root');
});

test('npm tests: the root script when there is one, otherwise one command for each nested package', async () => {
  const detected = async (files) => {
    const t = tempDir();
    try { writeTree(t.dir, files); return await discover(t.dir, { probeTools: false }); } finally { t.cleanup(); }
  };
  const pkg = (name, test) => ({ name, ...(test ? { scripts: { test } } : {}) });
  const nested = await detected({ 'package.json': { ...pkg('root'), workspaces: ['apps/*'] }, 'apps/web/package.json': pkg('web', 'vitest run'), 'apps/backend/package.json': pkg('backend', 'jest'), 'apps/mobile/package.json': pkg('mobile') });
  assert.deepEqual(names(nested, 'testCommands'), ['npm test --prefix apps/backend', 'npm test --prefix apps/web']);
  assert.match(nested.stack.testCommands[0].evidence[0], /apps\/backend\/package\.json scripts\.test/);
  const both = await detected({ 'package.json': pkg('root', 'turbo test'), 'apps/backend/package.json': pkg('backend', 'jest') });
  assert.deepEqual(names(both, 'testCommands'), ['npm test'], 'the root script is the one the project chose');
  const left = await detected({ 'package.json': pkg('root'), 'examples/a/package.json': pkg('a', 'jest'), 'tests/fixtures/b/package.json': pkg('b', 'jest'), 'apps/my app/package.json': pkg('c', 'jest'), 'apps/$(id)/package.json': pkg('d', 'jest'), '--x/package.json': pkg('e', 'jest') });
  assert.deepEqual(names(left, 'testCommands'), [], 'samples, test data and folders with an unusual name are left out');
});

test('PHP/Symfony project', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, {
      'composer.json': { name: 'acme/crm', require: { php: '>=8.2', 'symfony/framework-bundle': '^7.0', 'doctrine/orm': '^3', 'symfony/messenger': '^7' }, 'require-dev': { 'phpunit/phpunit': '^10' } },
      'composer.lock': '{}', 'symfony.lock': '{}', 'bin/console': '#!/usr/bin/env php', 'config/bundles.php': '<?php return [];',
      'src/Controller/HomeController.php': '<?php', 'src/Entity/User.php': '<?php', 'src/Repository/UserRepository.php': '<?php',
      'phpunit.xml.dist': '<phpunit/>', 'compose.yaml': 'services:\n  database:\n    image: postgres:16\n  mq:\n    image: rabbitmq:3\n', 'Dockerfile': 'FROM php:8.3',
    });
    const p = await discover(t.dir, { probeTools: false });
    assert.ok(p.classification.types.includes('SOFTWARE_PROJECT'));
    assert.ok(names(p, 'frameworks').includes('Symfony'));
    assert.ok(names(p, 'databases').includes('Doctrine ORM'));
    assert.ok(names(p, 'databases').includes('PostgreSQL'));
    assert.ok(names(p, 'messaging').includes('Symfony Messenger'));
    assert.ok(names(p, 'messaging').includes('RabbitMQ'));
    assert.ok(names(p, 'testFrameworks').includes('PHPUnit'));
    assert.ok(names(p, 'packageManagers').includes('Composer'));
    assert.ok(names(p, 'infrastructure').includes('Docker'));
    assert.ok(names(p, 'architecture').some((a) => a.includes('MVC')));
    assert.ok(!names(p, 'runtimes').includes('Node.js'));
  } finally { t.cleanup(); }
});

test('documentation-only repository', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'README.md': '# Handbook\n\nThe engineering handbook of the team, with guides and policies.\n', 'docs/onboarding.md': '# On', 'docs/policies.md': '# P', 'docs/guides/deploy.md': '# D', 'mkdocs.yml': 'site_name: x' });
    const p = await discover(t.dir, { probeTools: false });
    assert.equal(p.classification.primary, 'DOCUMENTATION_PROJECT');
    assert.ok(!p.classification.types.includes('SOFTWARE_PROJECT'));
    assert.ok(names(p, 'docTools').includes('MkDocs'));
    assert.equal(p.recommendedMode, 'GENERIC_MODE');
  } finally { t.cleanup(); }
});

test('startup workspace without source code', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'pitch-deck.md': '# Pitch', 'lean-canvas.md': '# Canvas', 'notes/market-research.md': '# Market', 'budget.xlsx': 'x' });
    const p = await discover(t.dir, { probeTools: false });
    assert.ok(p.classification.types.includes('STARTUP_PROJECT'), JSON.stringify(p.classification));
    assert.ok(!p.classification.types.includes('SOFTWARE_PROJECT'));
    assert.equal(p.recommendedMode, 'STARTUP_MODE');
  } finally { t.cleanup(); }
});

test('infrastructure and mixed projects; unknown workspace', async () => {
  const t = tempDir(); const u = tempDir();
  try {
    writeTree(t.dir, { 'main.tf': 'resource "x" "y" {}', 'k8s/deploy.yaml': 'apiVersion: apps/v1\nkind: Deployment\n', 'app/package.json': { name: 'web', dependencies: { react: '18' } }, 'app/src/a.jsx': '', 'app/src/b.jsx': '', 'app/src/c.jsx': '' });
    const p = await discover(t.dir, { probeTools: false });
    assert.ok(p.classification.types.includes('INFRASTRUCTURE_PROJECT'));
    assert.ok(p.classification.types.includes('MIXED_PROJECT'));
    assert.ok(names(p, 'infrastructure').includes('Terraform'));
    assert.ok(names(p, 'infrastructure').includes('Kubernetes'));
    writeTree(u.dir, { 'a.bin': 'xx', 'b.dat': 'yy' });
    const q = await discover(u.dir, { probeTools: false });
    assert.deepEqual(q.classification.types, ['UNKNOWN_PROJECT']);
  } finally { t.cleanup(); u.cleanup(); }
});

test('capabilities are verified by probing, not by mention', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'package.json': { name: 'x', scripts: { test: 'node --test' } }, 'Gemfile': "gem 'rails'", 'a.js': '', 'b.js': '', 'c.js': '' });
    const p = await discover(t.dir, { probeTools: true });
    const node = p.capabilities.find((c) => c.id === 'node');
    assert.equal(node.verification, 'VERIFIED');
    const ruby = p.capabilities.find((c) => c.id === 'ruby');
    assert.ok(ruby, 'ruby capability considered because Gemfile exists');
    assert.ok(['VERIFIED', 'UNAVAILABLE', 'UNKNOWN'].includes(ruby.verification));
    const tests = p.capabilities.find((c) => c.id === 'test-execution');
    assert.equal(tests.verification, 'DETECTED', 'tests were not run, so not VERIFIED');
  } finally { t.cleanup(); }
});
