import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ES module of the Home Assistant add-on
import { installIntegration, digest } from '../addons/nemesis/integration.mjs';

test('the integration is copied into custom_components, and an older copy is kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'nemesis-ha-'));
  const configDir = join(root, 'homeassistant');
  const backupDir = join(root, 'backups');
  assert.equal(installIntegration({ configDir, backupDir }), 'installed');
  const target = join(configDir, 'custom_components', 'nemesis_player');
  assert.equal(JSON.parse(readFileSync(join(target, 'manifest.json'), 'utf8')).domain, 'nemesis_player');
  // Home Assistant's byte-code cache does not count as a change.
  mkdirSync(join(target, '__pycache__'));
  writeFileSync(join(target, '__pycache__', 'x.pyc'), 'x');
  assert.equal(installIntegration({ configDir, backupDir }), 'current');
  writeFileSync(join(target, 'media_player.py'), '# hand-made');
  assert.equal(installIntegration({ configDir, backupDir }), 'updated');
  assert.notEqual(readFileSync(join(target, 'media_player.py'), 'utf8'), '# hand-made');
  const [backup] = readdirSync(backupDir);
  assert.equal(readFileSync(join(backupDir, backup, 'media_player.py'), 'utf8'), '# hand-made');
  assert.ok(existsSync(join(target, 'translations', 'en.json')));
  assert.equal(digest(join(root, 'missing')), null);
});
