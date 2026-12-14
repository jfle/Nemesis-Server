// Home Assistant add-on only: keeps the AtlasMedia Player integration in
// /homeassistant/custom_components/nemesis_player in step with this add-on,
// so every AtlasMedia player shows up in Home Assistant under Discovered as a
// media player. Home Assistant loads a new or changed integration only after
// a restart: the add-on then says so with a notification.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { fileURLToPath } from 'node:url';
const SOURCE = fileURLToPath(new URL('./integration/nemesis_player/', import.meta.url));

/** A digest of every file in a directory tree (names and contents), or null when it is missing. */
export function digest(dir) {
  if (!existsSync(dir)) return null;
  const hash = createHash('sha256');
  const walk = (path, rel) => {
    for (const name of readdirSync(path).sort()) {
      if (name === '__pycache__') continue;
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full, rel + name + '/');
      else hash.update(rel + name + '\0').update(readFileSync(full)).update('\0');
    }
  };
  walk(dir, '');
  return hash.digest('hex');
}

/**
 * Copies the bundled integration into Home Assistant's custom_components when
 * it differs. A copy that was there before is kept in /data first. Returns
 * 'installed', 'updated' or 'current'.
 */
export function installIntegration({ source = SOURCE, configDir = '/homeassistant', backupDir = '/data/integration-backups' } = {}) {
  const target = join(configDir, 'custom_components', 'nemesis_player');
  const before = digest(target);
  if (before === digest(source)) return 'current';
  if (before) {
    const backup = join(backupDir, new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(backupDir, { recursive: true });
    cpSync(target, backup, { recursive: true });
    rmSync(target, { recursive: true, force: true });
  }
  mkdirSync(join(configDir, 'custom_components'), { recursive: true });
  cpSync(source, target, { recursive: true });
  return before ? 'updated' : 'installed';
}

async function notify(message) {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  try {
    await fetch('http://supervisor/core/api/services/persistent_notification/create', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ notification_id: 'nemesis_integration', title: 'AtlasMedia Player', message }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The log line below still says it.
  }
}

export async function startIntegration(options) {
  if (options?.home_assistant_integration === false) return;
  if (!existsSync('/homeassistant')) {
    console.warn('[nemesis-addon] Home Assistant configuration folder not mapped; AtlasMedia integration not installed');
    return;
  }
  try {
    const result = installIntegration();
    if (result === 'current') return;
    const text = result === 'installed'
      ? 'The AtlasMedia Player integration is installed. Restart Home Assistant once: your AtlasMedia players then appear under Settings › Devices & services › Discovered.'
      : 'The AtlasMedia Player integration was updated. Restart Home Assistant to load the new version.';
    console.log('[nemesis-addon] AtlasMedia integration ' + result + '; Home Assistant needs a restart to load it');
    await notify(text);
  } catch (error) {
    console.warn('[nemesis-addon] Could not install the AtlasMedia integration:', error instanceof Error ? error.message : error);
  }
}
