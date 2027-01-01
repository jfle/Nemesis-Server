import { streamSSE } from 'hono/streaming';
import type { App } from './context.js';
import { authOf, servicesOf } from './context.js';
import { requireAuth } from './middleware.js';
import type { Database } from '../db/types.js';
import { nowIso } from '../util/time.js';

const POLL_INTERVAL_MS = 4_000;
const HEARTBEAT_INTERVAL_MS = 25_000;

async function changeSignature(db: Database, profileId: string): Promise<string> {
  const row = await db.queryOne<{ sig: string }>(
    `SELECT
       (SELECT COALESCE(MAX(updated_at), '') FROM libraries WHERE profile_id = ?) || '|' ||
       (SELECT COUNT(*) FROM library_items i JOIN libraries l ON l.id = i.library_id WHERE l.profile_id = ?) || '|' ||
       (SELECT COALESCE(MAX(i.updated_at), '') FROM library_items i JOIN libraries l ON l.id = i.library_id WHERE l.profile_id = ?) || '|' ||
       (SELECT COUNT(*) FROM viewing_events WHERE profile_id = ?) || '|' ||
       (SELECT COALESCE(MAX(recorded_at), '') FROM viewing_events WHERE profile_id = ?) || '|' ||
       (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') FROM explore_feedback WHERE profile_id = ?) || '|' ||
       (SELECT COUNT(*) || ':' || COALESCE(MAX(rated_at), '') FROM ratings WHERE profile_id = ?) || '|' ||
       (SELECT COUNT(*) FROM notifications WHERE profile_id = ? AND read_at IS NULL) || '|' ||
       (SELECT COALESCE(MAX(updated_at), '') FROM lists WHERE profile_id = ?) || '|' ||
       (SELECT COALESCE(MAX(updated_at), '') FROM profile_settings WHERE profile_id = ?) AS sig`,
    [profileId, profileId, profileId, profileId, profileId, profileId, profileId, profileId, profileId, profileId],
  );
  return row?.sig ?? '';
}

/**
 * `GET /api/events` — Server-Sent Events change feed for the signed-in
 * profile. Emits `ready`, then `change` whenever library/history/list/
 * settings/notification signatures move (polled server-side every few
 * seconds, so it behaves identically on Node/SQLite and Workers/D1), plus
 * periodic heartbeats. Clients re-fetch the affected views on `change`.
 */
export function registerRealtimeRoutes(app: App): void {
  app.get('/api/events', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const profileId = authOf(c).profileId;

    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      let lastSignature = '';
      try {
        lastSignature = await changeSignature(services.db, profileId);
      } catch {
        lastSignature = '';
      }
      await stream.writeSSE({ event: 'ready', data: JSON.stringify({ type: 'ready', at: nowIso() }) });

      await new Promise<void>((resolve) => {
        let stopped = false;
        const poll = setInterval(async () => {
          if (stopped) return;
          try {
            const signature = await changeSignature(services.db, profileId);
            if (signature !== lastSignature) {
              lastSignature = signature;
              await stream.writeSSE({ event: 'change', data: JSON.stringify({ type: 'change', at: nowIso() }) });
            }
          } catch {
            // Transient DB errors must not kill the stream.
          }
        }, POLL_INTERVAL_MS);
        const heartbeat = setInterval(() => {
          void stream.writeSSE({ event: 'heartbeat', data: '' }).catch(() => undefined);
        }, HEARTBEAT_INTERVAL_MS);
        poll.unref?.();
        heartbeat.unref?.();
        stream.onAbort(() => {
          stopped = true;
          clearInterval(poll);
          clearInterval(heartbeat);
          resolve();
        });
      });
    });
  });
}