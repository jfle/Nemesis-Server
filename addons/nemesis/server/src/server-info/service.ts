import type { Database } from '../db/types.js';
import { randomId } from '../util/ids.js';
import { nowIso } from '../util/time.js';

interface ServerInfoRow {
  value: string;
}

/**
 * Stable per-installation identity. Generated once, persisted in the
 * database, and exposed on `GET /api` so clients can key stored tokens by
 * server instance rather than by whichever URL (LAN direct, Nabu Casa
 * HTTPS ingress, reverse proxy) happened to reach it.
 */
export class ServerInfoService {
  constructor(private readonly db: Database) {}

  async getInstanceId(): Promise<string> {
    const existing = await this.db.queryOne<ServerInfoRow>(
      'SELECT value FROM server_info WHERE key = ?',
      ['instance_id'],
    );
    if (existing) return existing.value;

    const instanceId = randomId('inst');
    try {
      await this.db.execute('INSERT INTO server_info (key, value, updated_at) VALUES (?, ?, ?)', [
        'instance_id',
        instanceId,
        nowIso(),
      ]);
      return instanceId;
    } catch {
      // Lost a concurrent first-write race: serve the stored winner.
      const raced = await this.db.queryOne<ServerInfoRow>('SELECT value FROM server_info WHERE key = ?', ['instance_id']);
      if (raced) return raced.value;
      throw new Error('Could not initialise server instance id');
    }
  }
}
