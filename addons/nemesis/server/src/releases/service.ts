import type { Database } from '../db/types.js';
import type { LibraryService } from '../library/service.js';
import type { MetadataService } from '../metadata/service.js';
import { notFound } from '../util/errors.js';
import { randomId } from '../util/ids.js';
import { nowIso } from '../util/time.js';

export interface ReleaseEvent {
  seriesTmdbId: string;
  seriesTitle: string;
  season: number;
  episode: number;
  episodeTitle: string | null;
  airDate: string;
  overview: string | null;
}

export interface Notification {
  id: string;
  seriesTmdbId: string;
  season: number;
  episode: number;
  title: string;
  message: string;
  createdAt: string;
  readAt: string | null;
}

interface NotificationRow {
  id: string;
  series_tmdb_id: string;
  season: number;
  episode: number;
  title: string;
  message: string;
  created_at: string;
  read_at: string | null;
}

const MAX_SERIES = 120;
const MAX_SEASON_FETCHES = 80;
const NOTIFICATION_LOOKBACK_DAYS = 14;

function dateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dateString(date);
}

function rowToNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    seriesTmdbId: row.series_tmdb_id,
    season: row.season,
    episode: row.episode,
    title: row.title,
    message: row.message,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

/**
 * Upcoming/recent episode releases for library series, from TMDB season
 * data (cached server-side). Used for the calendar feed and for
 * new-episode notifications. Best-effort by design: unconfigured TMDB,
 * missing matches and per-series failures degrade to fewer events,
 * never to a failed request. Fetches are capped per call; TMDB season
 * responses are cached for 24h, so repeat calls are cheap.
 */
export class ReleasesService {
  constructor(
    private readonly db: Database,
    private readonly library: LibraryService,
    private readonly metadata: MetadataService,
  ) {}

  async upcoming(profileId: string, daysAhead: number): Promise<{
    generatedAt: string;
    days: number;
    enabled: boolean;
    truncated: boolean;
    events: ReleaseEvent[];
  }> {
    const today = dateString(new Date());
    const collected = await this.collect(profileId, today, addDays(today, daysAhead));
    return {
      generatedAt: nowIso(),
      days: daysAhead,
      enabled: this.metadata.enabled,
      truncated: collected.truncated,
      events: collected.events,
    };
  }

  /**
   * Creates notifications for episodes that aired in the lookback window,
   * are not yet watched, and whose series has notifications enabled.
   * Idempotent: the table's unique key makes re-generation a no-op.
   */
  async generateNotifications(profileId: string): Promise<{ created: number; notifications: Notification[]; unreadCount: number }> {
    const today = dateString(new Date());
    const collected = await this.collect(profileId, addDays(today, -NOTIFICATION_LOOKBACK_DAYS), today);
    let created = 0;
    const now = nowIso();
    for (const event of collected.events) {
      if (collected.watched.has(`${event.seriesTmdbId}:${event.season}:${event.episode}`)) continue;
      if (collected.noNotif.has(event.seriesTmdbId)) continue;
      const changed = await this.db.execute(
        `INSERT OR IGNORE INTO notifications (id, profile_id, series_tmdb_id, season, episode, title, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomId('ntf'),
          profileId,
          event.seriesTmdbId,
          event.season,
          event.episode,
          event.seriesTitle,
          `S${event.season}E${event.episode}${event.episodeTitle ? `: ${event.episodeTitle}` : ''} released on ${event.airDate}`,
          now,
        ],
      );
      created += changed;
    }
    const notifications = await this.listNotifications(profileId, false);
    return { created, notifications, unreadCount: notifications.filter((n) => n.readAt === null).length };
  }

  async listNotifications(profileId: string, unreadOnly: boolean): Promise<Notification[]> {
    const rows = await this.db.query<NotificationRow>(
      unreadOnly
        ? 'SELECT * FROM notifications WHERE profile_id = ? AND read_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 100'
        : 'SELECT * FROM notifications WHERE profile_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100',
      [profileId],
    );
    return rows.map(rowToNotification);
  }

  async markRead(profileId: string, notificationId: string): Promise<Notification> {
    const row = await this.db.queryOne<NotificationRow>(
      'SELECT * FROM notifications WHERE id = ? AND profile_id = ?',
      [notificationId, profileId],
    );
    if (!row) throw notFound('Notification not found');
    if (row.read_at === null) {
      await this.db.execute('UPDATE notifications SET read_at = ? WHERE id = ? AND profile_id = ?', [nowIso(), notificationId, profileId]);
      return this.listNotifications(profileId, false).then((all) => all.find((n) => n.id === notificationId) ?? rowToNotification(row));
    }
    return rowToNotification(row);
  }

  async markAllRead(profileId: string): Promise<number> {
    return this.db.execute('UPDATE notifications SET read_at = ? WHERE profile_id = ? AND read_at IS NULL', [nowIso(), profileId]);
  }

  private async collect(
    profileId: string,
    windowStart: string,
    windowEnd: string,
  ): Promise<{ events: ReleaseEvent[]; truncated: boolean; watched: Set<string>; noNotif: Set<string> }> {
    const watchedRows = await this.db.query<{ tmdb_id: string; season: number | null; episode: number | null }>(
      `SELECT DISTINCT tmdb_id, season, episode FROM viewing_events
       WHERE profile_id = ? AND media_type = 'series' AND event_type IN ('watched', 'finish')`,
      [profileId],
    );
    const watched = new Set(
      watchedRows
        .filter((row) => row.season !== null && row.episode !== null)
        .map((row) => `${row.tmdb_id}:${row.season}:${row.episode}`),
    );
    const result: { events: ReleaseEvent[]; truncated: boolean; watched: Set<string>; noNotif: Set<string> } = {
      events: [],
      truncated: false,
      watched,
      noNotif: new Set(),
    };
    if (!this.metadata.enabled) return result;

    // Distinct series across the profile's libraries (hidden items are
    // already excluded by listItems' default).
    const seriesById = new Map<string, { tmdbId: string; title: string }>();
    for (const library of await this.library.listLibraries(profileId)) {
      let offset = 0;
      for (;;) {
        const page = await this.library.listItems(profileId, library.id, { limit: 200, offset });
        for (const item of page.items) {
          if (item.mediaType !== 'series') continue;
          if (item.state.noNotif) result.noNotif.add(item.tmdbId);
          if (!seriesById.has(item.tmdbId)) seriesById.set(item.tmdbId, { tmdbId: item.tmdbId, title: item.title });
        }
        if (!page.hasMore) break;
        offset += page.items.length;
      }
    }
    const seriesList = [...seriesById.values()];
    if (seriesList.length > MAX_SERIES) result.truncated = true;

    let seasonFetches = 0;
    const lookbackFloor = addDays(windowStart, -60);
    outer: for (const series of seriesList.slice(0, MAX_SERIES)) {
      let details;
      try {
        details = await this.metadata.details('series', series.tmdbId);
      } catch {
        continue;
      }
      if (!details) continue;
      const seasons = details.seasons.filter((season) => season.episodeCount === null || season.episodeCount > 0);
      const maxSeason = seasons.reduce((max, season) => Math.max(max, season.seasonNumber), 0);
      for (const season of seasons) {
        const recentSeason =
          season.seasonNumber >= maxSeason - 1 ||
          season.airDate === null ||
          season.airDate >= lookbackFloor;
        if (!recentSeason) continue;
        if (seasonFetches >= MAX_SEASON_FETCHES) {
          result.truncated = true;
          break outer;
        }
        seasonFetches += 1;
        let seasonData;
        try {
          seasonData = await this.metadata.season(series.tmdbId, season.seasonNumber);
        } catch {
          continue;
        }
        if (!seasonData) continue;
        for (const episode of seasonData.episodes) {
          if (!episode.airDate || !/^\d{4}-\d{2}-\d{2}$/.test(episode.airDate)) continue;
          if (episode.airDate < windowStart || episode.airDate > windowEnd) continue;
          result.events.push({
            seriesTmdbId: series.tmdbId,
            seriesTitle: series.title,
            season: season.seasonNumber,
            episode: episode.episodeNumber,
            episodeTitle: episode.name,
            airDate: episode.airDate,
            overview: episode.overview,
          });
        }
      }
    }

    result.events.sort((a, b) =>
      a.airDate === b.airDate
        ? a.seriesTitle.localeCompare(b.seriesTitle) || a.season - b.season || a.episode - b.episode
        : a.airDate < b.airDate ? -1 : 1,
    );
    return result;
  }
}
