import type { Database } from '../db/types.js';
import { badRequest } from '../util/errors.js';
import { nowIso } from '../util/time.js';

export type ProfileSettings = Record<string, unknown>;

function clientSettings(settings: ProfileSettings): ProfileSettings {
  const { ai: _serverTranslation, ...client } = settings;
  return client;
}

interface SettingsRow {
  settings: string;
  updated_at: string;
}

/** Serialised size cap for one profile's settings document. */
const MAX_SETTINGS_BYTES = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertSettingsObject(value: unknown): ProfileSettings {
  if (!isRecord(value)) throw badRequest('settings must be a JSON object');
  return value;
}

/**
 * Per-profile settings sync: one JSON document per profile (player/UI
 * preferences), replaced wholesale by PUT and shallow-merged by PATCH
 * (a null value deletes the key). Deliberately separate from library
 * metadata so clients can sync preferences without touching content.
 */
export class SettingsService {
  constructor(private readonly db: Database) {}

  async get(profileId: string): Promise<{ settings: ProfileSettings; updatedAt: string | null }> {
    const row = await this.db.queryOne<SettingsRow>('SELECT settings, updated_at FROM profile_settings WHERE profile_id = ?', [profileId]);
    if (!row) return { settings: {}, updatedAt: null };
    try {
      const parsed: unknown = JSON.parse(row.settings);
      return { settings: isRecord(parsed) ? clientSettings(parsed) : {}, updatedAt: row.updated_at };
    } catch {
      return { settings: {}, updatedAt: row.updated_at };
    }
  }

  async put(profileId: string, settings: ProfileSettings): Promise<{ settings: ProfileSettings; updatedAt: string }> {
    settings = clientSettings(settings);
    const serialised = JSON.stringify(settings);
    if (new TextEncoder().encode(serialised).length > MAX_SETTINGS_BYTES) {
      throw badRequest(`settings must be at most ${MAX_SETTINGS_BYTES} bytes`);
    }
    const updatedAt = nowIso();
    await this.db.execute(
      `INSERT INTO profile_settings (profile_id, settings, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
      [profileId, serialised, updatedAt],
    );
    return { settings, updatedAt };
  }

  async patch(profileId: string, patch: ProfileSettings): Promise<{ settings: ProfileSettings; updatedAt: string }> {
    const current = (await this.get(profileId)).settings;
    const merged: ProfileSettings = { ...current };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    return this.put(profileId, merged);
  }
}
