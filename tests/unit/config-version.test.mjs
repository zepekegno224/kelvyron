// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Configuration format version: "1" is current; "2.1" is the former name of the same format and is
// read as is (never rewritten: a rewrite would change the digest of a trusted project file). Any
// other version is not applied until migrated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, bareEnv } from '../helpers.mjs';
import { CONFIG_VERSION, LEGACY_CONFIG_VERSIONS, isCurrentConfigVersion, loadConfig } from '../../runtime/core/config/config.mjs';

test('config format: "1" is current, "2.1" is its former name, other versions are not', () => {
  assert.equal(CONFIG_VERSION, '1');
  assert.deepEqual([...LEGACY_CONFIG_VERSIONS], ['2.1']);
  for (const v of ['1', '2.1']) assert.equal(isCurrentConfigVersion(v), true, v);
  for (const v of ['2.0', '2', '3', '', undefined, 1]) assert.equal(isCurrentConfigVersion(v), false, String(v));
});

test('config format: a global config under "1" or "2.1" is applied, another version is not', () => {
  for (const [version, applied] of [['1', true], ['2.1', true], ['9', false]]) {
    const t = tempDir();
    try {
      const env = bareEnv(t.dir);
      mkdirSync(env.BOOTSTRAP_HOME, { recursive: true });
      writeFileSync(join(env.BOOTSTRAP_HOME, 'config.json'), JSON.stringify({ configVersion: version, resources: { maxConcurrency: 3 } }));
      const { config, warnings } = loadConfig(t.dir, { env });
      assert.equal(config.configVersion, '1', 'the loaded config is always the current format');
      assert.equal(config.resources.maxConcurrency === 3, true, `${version}: global settings are read`);
      assert.equal(warnings.some((w) => /config version .* differs/.test(w)), !applied, `${version}: warning only for another version`);
    } finally { t.cleanup(); }
  }
});
