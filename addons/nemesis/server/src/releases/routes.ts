import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { optionalQuery } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { badRequest, unauthorized } from '../util/errors.js';
import { queryInt } from '../util/validate.js';
import { signHs256, verifyHs256 } from '../util/jwt.js';
import type { ReleaseEvent } from './service.js';

const CALENDAR_TOKEN_DAYS = 365;

function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function buildIcs(events: ReleaseEvent[], generatedAt: string): string {
  const stamp = generatedAt.replace(/[-:]/g, '').replace(/\..*$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AtlasMedia Server//Episode Calendar//EN',
    'X-WR-CALNAME:AtlasMedia Upcoming Episodes',
  ];
  for (const event of events) {
    const uid = `${event.seriesTmdbId}-${event.season}-${event.episode}`.replace(/[^A-Za-z0-9_-]/g, '-') + '@nemesis-server';
    const summary = escapeIcsText(
      `${event.seriesTitle} S${String(event.season).padStart(2, '0')}E${String(event.episode).padStart(2, '0')}${event.episodeTitle ? `: ${event.episodeTitle}` : ''}`,
    );
    lines.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${event.airDate.replace(/-/g, '')}`, `SUMMARY:${summary}`);
    if (event.overview) lines.push(`DESCRIPTION:${escapeIcsText(event.overview)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

/**
 * Calendar + notifications routes.
 *
 * `/api/calendar` accepts either a normal Bearer session or a scoped
 * calendar token (`?ct=`, a year-long HS256 JWT issued by
 * `/api/calendar/subscription`) so external calendar clients can poll it
 * without a user session. The scoped token only ever exposes upcoming
 * episode titles/dates for its own profile.
 */
export function registerReleasesRoutes(app: App): void {
  app.get('/api/calendar', async (c) => {
    const services = servicesOf(c);
    const config = services.config;
    let profileId: string;
    const calendarToken = c.req.query('ct');
    if (calendarToken) {
      let payload: Record<string, unknown>;
      try {
        payload = await verifyHs256(calendarToken, config.tokenSecret);
      } catch {
        throw unauthorized('Invalid calendar token');
      }
      if (payload.typ !== 'calendar' || typeof payload.pid !== 'string') {
        throw unauthorized('Invalid calendar token');
      }
      profileId = payload.pid;
      await services.auth.getProfile(profileId);
    } else {
      const header = c.req.header('authorization') ?? '';
      if (!header.toLowerCase().startsWith('bearer ')) throw unauthorized('Missing bearer token');
      const auth = await services.auth.authenticate(header.slice(7).trim());
      profileId = auth.profileId;
    }

    const days = queryInt(optionalQuery(c, 'days'), 30, { min: 1, max: 90 });
    const format = optionalQuery(c, 'format') ?? 'json';
    if (format !== 'json' && format !== 'ics') throw badRequest('format must be json or ics');

    const result = await services.releases.upcoming(profileId, days);
    if (format === 'ics') {
      return c.body(buildIcs(result.events, result.generatedAt), 200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nemesis-calendar.ics"',
      });
    }
    return c.json(result);
  });

  app.get('/api/calendar/subscription', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const exp = nowSeconds + CALENDAR_TOKEN_DAYS * 24 * 60 * 60;
    const token = await signHs256(
      { iss: 'nemesis', typ: 'calendar', pid: authOf(c).profileId, iat: nowSeconds, exp },
      services.config.tokenSecret,
    );
    return c.json({
      url: `${services.config.publicBaseUrl}/api/calendar?format=ics&ct=${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    });
  });

  app.get('/api/notifications', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const generated = await services.releases.generateNotifications(authOf(c).profileId);
    const unreadOnly = optionalQuery(c, 'unread') === 'true';
    const notifications = unreadOnly ? generated.notifications.filter((n) => n.readAt === null) : generated.notifications;
    return c.json({ notifications, unreadCount: generated.unreadCount, created: generated.created });
  });

  app.post('/api/notifications/read-all', requireAuth(), async (c) => {
    const services = servicesOf(c);
    return c.json({ updated: await services.releases.markAllRead(authOf(c).profileId) });
  });

  app.post('/api/notifications/:notificationId/read', requireAuth(), async (c) => {
    const services = servicesOf(c);
    return c.json({ notification: await services.releases.markRead(authOf(c).profileId, c.req.param('notificationId')) });
  });
}
