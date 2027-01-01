// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Evidence-based stack detection. Every detection carries the file(s) that support it. Nothing is
// reported without evidence.
import { readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

const LANG_EXT = {
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript', '.ts': 'TypeScript', '.tsx': 'TypeScript',
  '.php': 'PHP', '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.rb': 'Ruby', '.cs': 'C#',
  '.c': 'C', '.h': 'C', '.cpp': 'C++', '.hpp': 'C++', '.swift': 'Swift', '.dart': 'Dart', '.scala': 'Scala', '.ex': 'Elixir', '.exs': 'Elixir',
  '.sh': 'Shell', '.vue': 'Vue', '.svelte': 'Svelte', '.sql': 'SQL', '.tf': 'HCL',
};
export const DOC_EXT = new Set(['.md', '.mdx', '.rst', '.adoc', '.txt', '.org']);
export const OFFICE_EXT = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf', '.odt', '.ods', '.key', '.numbers', '.pages', '.csv']);

const NODE_DEPS = {
  frameworks: { react: 'React', next: 'Next.js', vue: 'Vue', nuxt: 'Nuxt', '@angular/core': 'Angular', svelte: 'Svelte', '@sveltejs/kit': 'SvelteKit', express: 'Express', fastify: 'Fastify', '@nestjs/core': 'NestJS', koa: 'Koa', electron: 'Electron', 'react-native': 'React Native', astro: 'Astro', remix: 'Remix', '@remix-run/react': 'Remix', hono: 'Hono' },
  testFrameworks: { jest: 'Jest', vitest: 'Vitest', mocha: 'Mocha', '@playwright/test': 'Playwright', cypress: 'Cypress', ava: 'AVA', '@testing-library/react': 'Testing Library' },
  databases: { pg: 'PostgreSQL', mysql2: 'MySQL', mysql: 'MySQL', mongodb: 'MongoDB', mongoose: 'MongoDB', sqlite3: 'SQLite', 'better-sqlite3': 'SQLite', redis: 'Redis', ioredis: 'Redis', '@prisma/client': 'Prisma ORM', prisma: 'Prisma ORM', typeorm: 'TypeORM', sequelize: 'Sequelize', 'drizzle-orm': 'Drizzle ORM', knex: 'Knex' },
  messaging: { amqplib: 'RabbitMQ', kafkajs: 'Kafka', bullmq: 'BullMQ', bull: 'Bull', '@aws-sdk/client-sqs': 'AWS SQS', nats: 'NATS' },
  buildSystems: { vite: 'Vite', webpack: 'Webpack', esbuild: 'esbuild', rollup: 'Rollup', turbo: 'Turborepo', nx: 'Nx', typescript: 'TypeScript compiler', '@swc/core': 'SWC', parcel: 'Parcel' },
};
const PHP_DEPS = {
  frameworks: { 'symfony/framework-bundle': 'Symfony', 'laravel/framework': 'Laravel', 'slim/slim': 'Slim', 'cakephp/cakephp': 'CakePHP', 'api-platform/core': 'API Platform', 'symfony/ux-turbo': 'Symfony UX' },
  testFrameworks: { 'phpunit/phpunit': 'PHPUnit', 'pestphp/pest': 'Pest', 'behat/behat': 'Behat', 'symfony/phpunit-bridge': 'PHPUnit' },
  databases: { 'doctrine/orm': 'Doctrine ORM', 'doctrine/doctrine-bundle': 'Doctrine', 'doctrine/mongodb-odm': 'MongoDB', 'predis/predis': 'Redis' },
  messaging: { 'symfony/messenger': 'Symfony Messenger', 'php-amqplib/php-amqplib': 'RabbitMQ', 'enqueue/enqueue': 'Enqueue' },
};
const PY_DEPS = {
  frameworks: { django: 'Django', flask: 'Flask', fastapi: 'FastAPI', starlette: 'Starlette', streamlit: 'Streamlit' },
  testFrameworks: { pytest: 'pytest', 'pytest-django': 'pytest' },
  databases: { 'psycopg2': 'PostgreSQL', 'psycopg': 'PostgreSQL', sqlalchemy: 'SQLAlchemy', pymongo: 'MongoDB', redis: 'Redis' },
  messaging: { celery: 'Celery', 'kafka-python': 'Kafka', pika: 'RabbitMQ' },
};

const LOCKS = { 'package-lock.json': 'npm', 'yarn.lock': 'Yarn', 'pnpm-lock.yaml': 'pnpm', 'bun.lockb': 'Bun', 'bun.lock': 'Bun', 'composer.lock': 'Composer', 'poetry.lock': 'Poetry', 'uv.lock': 'uv', 'Pipfile.lock': 'Pipenv', 'Cargo.lock': 'Cargo', 'go.sum': 'Go modules', 'Gemfile.lock': 'Bundler' };

import { readRegularFile } from '../core/util/fs.mjs';
const read = (f, max = 400000) => { const r = readRegularFile(f, { maxBytes: max }); return r.buf ? r.buf.toString('utf8') : null; };
const parseJson = (f) => { try { return JSON.parse(read(f) ?? 'null'); } catch { return null; } };

/**
 * The npm test commands, as [command, package.json] pairs. They run at the root of the project: the
 * test script of the root package when it has one; otherwise one command for each nested package
 * that has its own (`npm test` at the root of such a repository only says "Missing script"). At most
 * MAX_NESTED_TESTS packages, without samples and test data. The command is split on spaces and shown to agents,
 * so a folder with an unusual name is left out.
 */
const MAX_NESTED_TESTS = 5;
const SAMPLE_DIR = /(^|\/)(examples?|samples?|fixtures?|templates?|demos?|tests?|__tests__|vendor|third_party)\//i;
function npmTestCommands(packages) {
  if (packages.includes('package.json')) return [['npm test', 'package.json']];
  return packages.filter((r) => /^[\w@][\w.@-]*(\/[\w@][\w.@-]*)*\/package\.json$/.test(r) && !SAMPLE_DIR.test(r)).sort().slice(0, MAX_NESTED_TESTS)
    .map((r) => [`npm test --prefix ${r.slice(0, -'/package.json'.length)}`, r]);
}

export function detectStack(root, files) {
  const rel = files.map((f) => f.slice(root.length + 1));
  const found = {}; // category -> Map(name -> Set(evidence))
  const add = (cat, name, ev) => { (found[cat] ??= new Map()); if (!found[cat].has(name)) found[cat].set(name, new Set()); found[cat].get(name).add(ev); };
  const extCount = {};
  const testPackages = []; // the package.json files with a test script
  for (const r of rel) {
    const lang = LANG_EXT[extname(r).toLowerCase()];
    if (lang) extCount[lang] = (extCount[lang] ?? 0) + 1;
    const b = basename(r);
    if (LOCKS[b]) add('packageManagers', LOCKS[b], r);
    if (b === 'package.json' && !r.includes('node_modules')) {
      const pkg = parseJson(join(root, r)) ?? {};
      add('runtimes', 'Node.js', r);
      const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
      for (const [cat, map] of Object.entries(NODE_DEPS)) for (const [d, name] of Object.entries(map)) if (deps[d]) add(cat, name, `${r} (${d})`);
      if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) testPackages.push(r);
      if (/node --test/.test(pkg.scripts?.test ?? '')) add('testFrameworks', 'Node.js test runner', `${r} scripts.test`);
      // The root package only: the command runs at the root, where the script of a nested package is
      // missing. Kept apart from the test commands: a type check is not a test.
      const typecheck = r === 'package.json' && ['typecheck', 'type-check'].find((s) => typeof pkg.scripts?.[s] === 'string' && pkg.scripts[s].trim());
      if (typecheck) add('typecheckCommands', `npm run ${typecheck}`, `${r} scripts.${typecheck}`);
      if (pkg.workspaces) add('architecture', 'JavaScript monorepo (workspaces)', r);
      if (!rel.some((x) => LOCKS[basename(x)] && ['npm', 'Yarn', 'pnpm', 'Bun'].includes(LOCKS[basename(x)]))) add('packageManagers', 'npm (assumed: no lock file)', r);
    }
    if (b === 'composer.json') {
      const c = parseJson(join(root, r)) ?? {};
      add('runtimes', 'PHP', r);
      const deps = { ...c.require, ...c['require-dev'] };
      for (const [cat, map] of Object.entries(PHP_DEPS)) for (const [d, name] of Object.entries(map)) if (deps[d]) add(cat, name, `${r} (${d})`);
      if (c.require?.php) add('runtimeVersions', `PHP ${c.require.php}`, r);
    }
    if (b === 'symfony.lock' || r === 'bin/console' || r === 'config/bundles.php') add('frameworks', 'Symfony', r);
    if (b === 'artisan') add('frameworks', 'Laravel', r);
    if (['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'].includes(b)) {
      add('runtimes', 'Python', r);
      const text = (read(join(root, r)) ?? '').toLowerCase();
      for (const [cat, map] of Object.entries(PY_DEPS)) for (const [d, name] of Object.entries(map)) if (new RegExp(`(^|[\\s"'\\[])${d.replace('-', '[-_]')}([\\s"'=<>~!\\],;]|$)`, 'm').test(text)) add(cat, name, `${r} (${d})`);
    }
    if (b === 'manage.py') add('frameworks', 'Django', r);
    if (b === 'go.mod') add('runtimes', 'Go', r);
    if (b === 'Cargo.toml') add('runtimes', 'Rust', r);
    if (b === 'pom.xml') { add('runtimes', 'JVM', r); add('buildSystems', 'Maven', r); }
    if (/^build\.gradle(\.kts)?$/.test(b)) { add('runtimes', 'JVM', r); add('buildSystems', 'Gradle', r); }
    if (b === 'Gemfile') { add('runtimes', 'Ruby', r); if (/['"]rails['"]/.test(read(join(root, r)) ?? '')) add('frameworks', 'Ruby on Rails', r); }
    if (/\.(csproj|sln|fsproj)$/.test(b)) add('runtimes', '.NET', r);
    if (b === 'Makefile') add('buildSystems', 'Make', r);
    if (b === 'CMakeLists.txt') add('buildSystems', 'CMake', r);
    if (/^Dockerfile/.test(b) || b.endsWith('.dockerfile')) add('infrastructure', 'Docker', r);
    if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(b)) {
      add('infrastructure', 'Docker Compose', r);
      const t = read(join(root, r)) ?? '';
      for (const [re, name, cat] of [[/image:\s*['"]?postgres/i, 'PostgreSQL', 'databases'], [/image:\s*['"]?(mysql|mariadb)/i, 'MySQL/MariaDB', 'databases'], [/image:\s*['"]?mongo/i, 'MongoDB', 'databases'], [/image:\s*['"]?redis/i, 'Redis', 'databases'], [/image:\s*['"]?rabbitmq/i, 'RabbitMQ', 'messaging'], [/image:\s*['"]?(confluentinc|bitnami)\/kafka|image:\s*['"]?kafka/i, 'Kafka', 'messaging']]) if (re.test(t)) add(cat, name, `${r} (service image)`);
    }
    if (extname(b) === '.tf') add('infrastructure', 'Terraform', r);
    if (b === 'Chart.yaml') add('infrastructure', 'Helm', r);
    if (b === 'Pulumi.yaml') add('infrastructure', 'Pulumi', r);
    if (/(^|\/)(playbook|site)\.ya?ml$/.test(r) || /(^|\/)roles\/[^/]+\/tasks\//.test(r)) add('infrastructure', 'Ansible', r);
    if (/\.ya?ml$/.test(b) && /(^|\/)(k8s|kubernetes|manifests|deploy)\//.test(r)) { const t = read(join(root, r)) ?? ''; if (/^apiVersion:/m.test(t) && /^kind:/m.test(t)) add('infrastructure', 'Kubernetes', r); }
    if (/^\.github\/workflows\/.+\.ya?ml$/.test(r)) add('ci', 'GitHub Actions', r);
    if (b === '.gitlab-ci.yml') add('ci', 'GitLab CI', r);
    if (b === 'Jenkinsfile') add('ci', 'Jenkins', r);
    if (/^\.circleci\/config\.ya?ml$/.test(r)) add('ci', 'CircleCI', r);
    if (b === 'azure-pipelines.yml') add('ci', 'Azure Pipelines', r);
    if (['vercel.json', 'netlify.toml', 'fly.toml', 'Procfile', 'app.yaml', 'render.yaml', 'serverless.yml'].includes(b)) add('deployment', { 'vercel.json': 'Vercel', 'netlify.toml': 'Netlify', 'fly.toml': 'Fly.io', Procfile: 'Heroku-style Procfile', 'app.yaml': 'Google App Engine', 'render.yaml': 'Render', 'serverless.yml': 'Serverless Framework' }[b], r);
    if (['phpunit.xml', 'phpunit.xml.dist'].includes(b)) add('testFrameworks', 'PHPUnit', r);
    if (/^(jest|vitest|playwright|cypress)\.config\./.test(b)) add('testFrameworks', { jest: 'Jest', vitest: 'Vitest', playwright: 'Playwright', cypress: 'Cypress' }[b.split('.')[0]], r);
    if (b === 'pytest.ini' || b === 'conftest.py') add('testFrameworks', 'pytest', r);
    if (['mkdocs.yml', 'docusaurus.config.js', 'docusaurus.config.ts', 'conf.py', 'book.toml', '_config.yml', 'antora.yml'].includes(b)) add('docTools', { 'mkdocs.yml': 'MkDocs', 'conf.py': 'Sphinx', 'book.toml': 'mdBook', '_config.yml': 'Jekyll', 'antora.yml': 'Antora' }[b] ?? 'Docusaurus', r);
    if (['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules', 'copilot-instructions.md'].includes(b) || /^\.(claude|codex|cursor)\//.test(r)) add('agentInstructions', b === 'copilot-instructions.md' ? 'GitHub Copilot instructions' : /^\.(claude|codex|cursor)\//.test(r) ? `${r.split('/')[0]}/` : b, r);
    if (/^\.kelvyron\//.test(r)) add('existingWorkflows', 'KELVYRON', r);
  }
  for (const [command, r] of npmTestCommands(testPackages)) add('testCommands', command, `${r} scripts.test`);
  for (const [lang, n] of Object.entries(extCount)) add('languages', lang, `${n} source file(s)`);
  if (rel.some((r) => /^(apps|packages|services)\/[^/]+\/(package\.json|composer\.json|go\.mod|pyproject\.toml)$/.test(r))) add('architecture', 'Multi-package repository', 'apps/ packages/ or services/ manifests');
  if (rel.some((r) => /^src\/(Controller|Entity|Repository)\//.test(r))) add('architecture', 'MVC layout (Controller/Entity/Repository)', 'src/');
  const out = {};
  for (const [cat, m] of Object.entries(found)) out[cat] = [...m].map(([name, ev]) => ({ name, evidence: [...ev].slice(0, 5), status: name.includes('(assumed') ? 'ASSUMED' : 'DETECTED' }));
  return { stack: out, extCount, relFiles: rel };
}
