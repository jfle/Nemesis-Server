import type { ServerConfig } from '../config.js';
import type { Database } from '../db/types.js';
import { badRequest, notFound } from '../util/errors.js';
import { randomId, sha256Hex } from '../util/ids.js';
import { toIso, nowIso } from '../util/time.js';
import {
  MEDIA_TYPES,
  VIEWING_EVENT_SOURCES,
  VIEWING_EVENT_TYPES,
  mediaTarget,
} from '../types.js';
import type {
  MediaTarget,
  MediaType,
  NewViewingEvent,
  ViewingEvent,
  ViewingEventSource,
  ViewingEventType,
} from '../types.js';

interface EventRow {
  id: string;
  profile_id: string;
  session_id: string | null;
  media_type: MediaType;
  tmdb_id: string;
  season: number | null;
  episode: number | null;
  event_type: ViewingEventType;
  position_seconds: number | null;
  duration_seconds: number | null;
  occurred_at: string;
  recorded_at: string;
  source: ViewingEventSource;
  device_id: string | null;
  payload: string | null;
  rn?: number;
}

interface SessionRow {
  id: string;
  profile_id: string;
  device_id: string | null;
  media_type: MediaType;
  tmdb_id: string;
  season: number | null;
  episode: number | null;
  started_at: string;
  last_event_at: string;
  ended_at: string | null;
  position_seconds: number;
  duration_seconds: number | null;
  finished: number;
  source: string;
}

export interface ViewingSession {
  id: string;
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  startedAt: string;
  lastEventAt: string;
  endedAt: string | null;
  positionSeconds: number;
  durationSeconds: number | null;
  finished: boolean;
  source: string;
}

export interface HistoryEntry {
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  eventType: ViewingEventType;
  watched: boolean;
  inProgress: boolean;
  progress: number | null;
  playheadSeconds: number | null;
  durationSeconds: number | null;
  plays: number;
  firstSeenAt: string;
  lastWatchedAt: string;
  source: ViewingEventSource;
  sessionId: string | null;
}

export interface HistoryQuery {
  mediaType?: MediaType;
  watched?: boolean;
  since?: string;
  until?: string;
  limit: number;
  offset: number;
}

export interface HistoryPage {
  items: HistoryEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ContinueWatchingEntry extends HistoryEntry {
  dismissed: boolean;
}

export interface HistoryStats {
  generatedAt: string;
  windowDays: number;
  totals: {
    events: number;
    targets: number;
    watchedTargets: number;
    inProgressTargets: number;
    movieTargets: number;
    seriesTargets: number;
    watchedMinutes: number;
  };
  activity: Array<{ day: string; events: number; targets: number }>;
  topTitles: Array<{ mediaType: MediaType; tmdbId: string; plays: number; minutes: number }>;
  firstEventAt: string | null;
  lastEventAt: string | null;
}

export interface MediaHistory {
  mediaType: MediaType;
  tmdbId: string;
  targets: HistoryEntry[];
  events: ViewingEvent[];
}

export interface HistoryServiceOptions {
  now?: () => Date;
}

/**
 * Append-only viewing history.
 *
 * Every write is an event insert. Watch state, progress, continue-watching and
 * statistics are always derived from events, so history can never drift out of
 * sync with what the player reported.
 */
export class HistoryService {
  constructor(
    private readonly db: Database,
    private readonly config: ServerConfig,
    private readonly options: HistoryServiceOptions = {},
  ) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  // ----------------------------------------------------------------- writes

  async startSession(
    profileId: string,
    input: {
      mediaType: MediaType;
      tmdbId: string;
      season?: number | null;
      episode?: number | null;
      positionSeconds?: number | null;
      deviceId?: string | null;
      occurredAt?: string;
    },
  ): Promise<{ session: ViewingSession; event: ViewingEvent }> {
    const target = validateTarget(input);
    const occurredAt = input.occurredAt ? toIso(input.occurredAt) : nowIso(this.now());
    const session = await this.createSessionRow(profileId, target, {
      startedAt: occurredAt,
      positionSeconds: input.positionSeconds ?? 0,
      deviceId: input.deviceId ?? null,
      source: 'player',
    });
    const event = await this.appendEvent(profileId, {
      ...target,
      eventType: 'start',
      positionSeconds: input.positionSeconds ?? 0,
      occurredAt,
      source: 'player',
      deviceId: input.deviceId ?? null,
      sessionId: session.id,
    });
    return { session, event };
  }

  async endSession(
    profileId: string,
    sessionId: string,
    input: { positionSeconds?: number | null; durationSeconds?: number | null; finished?: boolean } = {},
  ): Promise<{ session: ViewingSession; event: ViewingEvent }> {
    const session = await this.requireSession(profileId, sessionId);
    const eventType: ViewingEventType = input.finished ? 'finish' : 'stop';
    const event = await this.appendEvent(profileId, {
      mediaType: session.mediaType,
      tmdbId: session.tmdbId,
      season: session.season,
      episode: session.episode,
      eventType,
      positionSeconds: input.positionSeconds ?? session.positionSeconds,
      durationSeconds: input.durationSeconds ?? session.durationSeconds,
      source: 'player',
      deviceId: null,
      sessionId: session.id,
    });
    const refreshed = await this.requireSession(profileId, sessionId);
    return { session: refreshed, event };
  }

  /**
   * Appends one viewing event. Player events without a session id get a
   * lazily-created session so clients can post a single `progress` event.
   */
  async appendEvent(profileId: string, input: NewViewingEvent): Promise<ViewingEvent> {
    const target = validateTarget(input);
    const eventType = validateEventType(input.eventType);
    const source = validateSource(input.source ?? 'api');
    const occurredAt = input.occurredAt ? toIso(input.occurredAt) : nowIso(this.now());
    const recordedAt = nowIso(this.now());
    const position = input.positionSeconds ?? null;
    const duration = input.durationSeconds ?? null;

    if (position !== null && (!Number.isFinite(position) || position < 0)) {
      throw badRequest('positionSeconds must be a positive number');
    }
    if (duration !== null && (!Number.isFinite(duration) || duration < 0)) {
      throw badRequest('durationSeconds must be a positive number');
    }

    let sessionId = input.sessionId ?? null;
    if (sessionId) {
      const session = await this.requireSession(profileId, sessionId);
      if (
        session.mediaType !== target.mediaType ||
        session.tmdbId !== target.tmdbId ||
        (session.season ?? null) !== target.season ||
        (session.episode ?? null) !== target.episode
      ) {
        throw badRequest('Event target does not match its viewing session');
      }
    } else if (isPlayerEvent(eventType)) {
      const session = await this.createSessionRow(profileId, target, {
        startedAt: occurredAt,
        positionSeconds: position ?? 0,
        deviceId: input.deviceId ?? null,
        source: 'player',
      });
      sessionId = session.id;
    }

    const id = input.id ?? randomId('evt');
    const payload = input.payload === undefined ? null : JSON.stringify(input.payload);

    await this.db.execute(
      `INSERT ${input.id ? 'OR IGNORE ' : ''}INTO viewing_events
         (id, profile_id, session_id, media_type, tmdb_id, season, episode, event_type,
          position_seconds, duration_seconds, occurred_at, recorded_at, source, device_id, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        profileId,
        sessionId,
        target.mediaType,
        target.tmdbId,
        target.season,
        target.episode,
        eventType,
        position,
        duration,
        occurredAt,
        recordedAt,
        source,
        input.deviceId ?? null,
        payload,
      ],
    );

    if (sessionId) {
      await this.applySessionUpdate(sessionId, eventType, occurredAt, position, duration);
    }

    return {
      id,
      profileId,
      sessionId,
      mediaType: target.mediaType,
      tmdbId: target.tmdbId,
      season: target.season,
      episode: target.episode,
      eventType,
      positionSeconds: position,
      durationSeconds: duration,
      occurredAt,
      recordedAt,
      source,
      deviceId: input.deviceId ?? null,
      payload: input.payload ?? null,
    };
  }

  /** Marks a title (or episode) watched/unwatched by appending an event. */
  async recordManualWatch(profileId: string, target: MediaTarget, watched: boolean): Promise<ViewingEvent> {
    const latest = await this.latestTargetEvent(profileId, target);
    return this.appendEvent(profileId, {
      ...target,
      eventType: watched ? 'watched' : 'unwatched',
      positionSeconds: watched ? (latest?.duration_seconds ?? latest?.position_seconds ?? null) : 0,
      durationSeconds: latest?.duration_seconds ?? null,
      source: 'manual',
      sessionId: latest?.session_id ?? null,
    });
  }

  /** Idempotent event id used by importers. */
  async deterministicEventId(parts: ReadonlyArray<string>): Promise<string> {
    return `evt_${(await sha256Hex(parts.join('\u0000'))).slice(0, 32)}`;
  }

  // ------------------------------------------------------------------ reads

  async latestTargetEvent(profileId: string, target: MediaTarget): Promise<EventRow | null> {
    return this.db.queryOne<EventRow>(
      `SELECT * FROM viewing_events
        WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?
          AND COALESCE(season, -1) = ? AND COALESCE(episode, -1) = ?
        ORDER BY occurred_at DESC, recorded_at DESC, rowid DESC
        LIMIT 1`,
      [profileId, target.mediaType, target.tmdbId, target.season ?? -1, target.episode ?? -1],
    );
  }

  async watchedState(profileId: string, target: MediaTarget): Promise<'watched' | 'in_progress' | 'unwatched'> {
    const latest = await this.latestTargetEvent(profileId, target);
    if (!latest) return 'unwatched';
    if (latest.event_type === 'finish' || latest.event_type === 'watched') return 'watched';
    if (latest.event_type === 'unwatched') return 'unwatched';
    return 'in_progress';
  }

  async history(profileId: string, query: HistoryQuery): Promise<HistoryPage> {
    // The LATEST_EVENTS_CTE is already scoped to this profile, so the extra
    // predicate here would add an unused placeholder.
    const filters: string[] = [];
    const filterParams: Array<string | number> = [];

    if (query.mediaType) {
      filters.push('l.media_type = ?');
      filterParams.push(query.mediaType);
    }
    if (query.watched === true) {
      filters.push("l.event_type IN ('finish', 'watched')");
    } else if (query.watched === false) {
      filters.push("l.event_type NOT IN ('finish', 'watched')");
    }
    if (query.since) {
      filters.push('l.occurred_at >= ?');
      filterParams.push(toIso(query.since));
    }
    if (query.until) {
      filters.push('l.occurred_at <= ?');
      filterParams.push(toIso(query.until));
    }
    const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';

    const rows = await this.db.query<EventRow & { plays: number; first_seen: string }>(
      `${LATEST_EVENTS_CTE}
       , aggregates AS (
         SELECT media_type, tmdb_id, COALESCE(season, -1) AS s, COALESCE(episode, -1) AS ep,
                COUNT(*) AS plays, MIN(occurred_at) AS first_seen
           FROM viewing_events
          WHERE profile_id = ?
          GROUP BY media_type, tmdb_id, COALESCE(season, -1), COALESCE(episode, -1)
       )
       SELECT l.*, aggregates.plays, aggregates.first_seen
         FROM latest l
         JOIN aggregates
           ON aggregates.media_type = l.media_type
          AND aggregates.tmdb_id = l.tmdb_id
          AND aggregates.s = COALESCE(l.season, -1)
          AND aggregates.ep = COALESCE(l.episode, -1)
        ${where}
        ORDER BY l.occurred_at DESC, l.recorded_at DESC, l.id DESC
        LIMIT ? OFFSET ?`,
      [profileId, profileId, ...filterParams, query.limit, query.offset],
    );

    const totalRow = await this.db.queryOne<{ total: number }>(
      `${LATEST_EVENTS_CTE}
       SELECT COUNT(*) AS total FROM latest l ${where}`,
      [profileId, ...filterParams],
    );

    const total = Number(totalRow?.total ?? 0);
    return {
      items: rows.map(rowToHistoryEntry),
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + rows.length < total,
    };
  }

  /** Latest history entries for targets that received an event recorded at or after [since]. */
  async historyChangedSince(profileId: string, since: string): Promise<HistoryEntry[]> {
    const latestCtes = LATEST_EVENTS_CTE.trim().replace(/^WITH\s+/i, '');
    const rows = await this.db.query<EventRow & { plays: number; first_seen: string }>(
      `WITH changed AS (
         SELECT DISTINCT media_type, tmdb_id, COALESCE(season, -1) AS s, COALESCE(episode, -1) AS ep
           FROM viewing_events
          WHERE profile_id = ? AND recorded_at >= ?
       ),
       ${latestCtes},
       aggregates AS (
         SELECT media_type, tmdb_id, COALESCE(season, -1) AS s, COALESCE(episode, -1) AS ep,
                COUNT(*) AS plays, MIN(occurred_at) AS first_seen
           FROM viewing_events
          WHERE profile_id = ?
          GROUP BY media_type, tmdb_id, COALESCE(season, -1), COALESCE(episode, -1)
       )
       SELECT l.*, aggregates.plays, aggregates.first_seen
         FROM latest l
         JOIN changed c
           ON c.media_type = l.media_type
          AND c.tmdb_id = l.tmdb_id
          AND c.s = COALESCE(l.season, -1)
          AND c.ep = COALESCE(l.episode, -1)
         JOIN aggregates
           ON aggregates.media_type = l.media_type
          AND aggregates.tmdb_id = l.tmdb_id
          AND aggregates.s = COALESCE(l.season, -1)
          AND aggregates.ep = COALESCE(l.episode, -1)
        ORDER BY l.occurred_at DESC, l.recorded_at DESC, l.id DESC`,
      [profileId, since, profileId, profileId],
    );
    return rows.map(rowToHistoryEntry);
  }

  async continueWatching(profileId: string, limit = 20, windowDays?: number): Promise<ContinueWatchingEntry[]> {
    const days = windowDays ?? this.config.continueWatchingDays;
    const since = new Date(this.now().getTime() - days * 24 * 60 * 60 * 1000).toISOString();

    const rows = await this.db.query<EventRow & { dismissed: number | null }>(
      `${LATEST_EVENTS_CTE}
       , visible AS (
         SELECT l.*, COALESCE(ms.dismissed, 0) AS dismissed,
                ROW_NUMBER() OVER (
                  PARTITION BY l.media_type, l.tmdb_id
                  ORDER BY l.occurred_at DESC, l.recorded_at DESC, l.id DESC
                ) AS title_rank
           FROM latest l
           LEFT JOIN media_state ms
             ON ms.profile_id = l.profile_id
            AND ms.media_type = l.media_type
            AND ms.tmdb_id = l.tmdb_id
          WHERE l.event_type NOT IN ('finish', 'watched', 'unwatched')
            AND l.occurred_at >= ?
            AND (l.duration_seconds IS NULL OR l.duration_seconds <= 0
                 OR l.position_seconds IS NULL
                 OR l.position_seconds < l.duration_seconds * 0.95)
       )
       SELECT * FROM visible
        WHERE title_rank = 1 AND dismissed = 0
        ORDER BY occurred_at DESC
        LIMIT ?`,
      [profileId, since, limit],
    );

    return rows.map((row) => ({ ...rowToHistoryEntry(row), dismissed: row.dismissed === 1 }));
  }

  async stats(profileId: string, windowDays = 30): Promise<HistoryStats> {
    const now = this.now();
    const since = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    const totalsRow = await this.db.queryOne<{
      targets: number;
      watched_targets: number | null;
      in_progress_targets: number | null;
      movie_targets: number | null;
      series_targets: number | null;
      watched_seconds: number | null;
    }>(
      `${LATEST_EVENTS_CTE}
       SELECT
         COUNT(*) AS targets,
         SUM(CASE WHEN event_type IN ('finish', 'watched') THEN 1 ELSE 0 END) AS watched_targets,
         SUM(CASE WHEN event_type IN ('start', 'progress', 'pause', 'resume') THEN 1 ELSE 0 END) AS in_progress_targets,
         SUM(CASE WHEN media_type = 'movie' THEN 1 ELSE 0 END) AS movie_targets,
         SUM(CASE WHEN media_type = 'series' THEN 1 ELSE 0 END) AS series_targets,
         SUM(CASE WHEN event_type IN ('finish', 'watched')
                  THEN COALESCE(duration_seconds, position_seconds, 0) ELSE 0 END) AS watched_seconds
       FROM latest`,
      [profileId],
    );

    const activity = await this.db.query<{ day: string; events: number; targets: number }>(
      `SELECT substr(occurred_at, 1, 10) AS day,
              COUNT(*) AS events,
              COUNT(DISTINCT media_type || ':' || tmdb_id || ':' || COALESCE(season, -1) || ':' || COALESCE(episode, -1)) AS targets
         FROM viewing_events
        WHERE profile_id = ? AND occurred_at >= ?
        GROUP BY day
        ORDER BY day`,
      [profileId, since],
    );

    const topTitles = await this.db.query<{
      media_type: MediaType;
      tmdb_id: string;
      plays: number;
      seconds: number | null;
    }>(
      `SELECT media_type, tmdb_id, COUNT(*) AS plays,
              SUM(COALESCE(duration_seconds, position_seconds, 0)) AS seconds
         FROM viewing_events
        WHERE profile_id = ?
          AND occurred_at >= ?
          AND event_type IN ('finish', 'watched')
        GROUP BY media_type, tmdb_id
        ORDER BY plays DESC, seconds DESC
        LIMIT 10`,
      [profileId, since],
    );

    const bounds = await this.db.queryOne<{ first_event: string | null; last_event: string | null; events: number }>(
      `SELECT MIN(occurred_at) AS first_event, MAX(occurred_at) AS last_event, COUNT(*) AS events
         FROM viewing_events WHERE profile_id = ?`,
      [profileId],
    );

    return {
      generatedAt: nowIso(now),
      windowDays,
      totals: {
        events: Number(bounds?.events ?? 0),
        targets: Number(totalsRow?.targets ?? 0),
        watchedTargets: Number(totalsRow?.watched_targets ?? 0),
        inProgressTargets: Number(totalsRow?.in_progress_targets ?? 0),
        movieTargets: Number(totalsRow?.movie_targets ?? 0),
        seriesTargets: Number(totalsRow?.series_targets ?? 0),
        watchedMinutes: Math.round((Number(totalsRow?.watched_seconds ?? 0) / 60) * 10) / 10,
      },
      activity: activity.map((row) => ({
        day: row.day,
        events: Number(row.events),
        targets: Number(row.targets),
      })),
      topTitles: topTitles.map((row) => ({
        mediaType: row.media_type,
        tmdbId: row.tmdb_id,
        plays: Number(row.plays),
        minutes: Math.round((Number(row.seconds ?? 0) / 60) * 10) / 10,
      })),
      firstEventAt: bounds?.first_event ?? null,
      lastEventAt: bounds?.last_event ?? null,
    };
  }

  async mediaHistory(profileId: string, mediaType: MediaType, tmdbId: string): Promise<MediaHistory> {
    const rows = await this.db.query<EventRow>(
      `SELECT * FROM viewing_events
        WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?
        ORDER BY occurred_at DESC, recorded_at DESC, rowid DESC
        LIMIT 500`,
      [profileId, mediaType, tmdbId],
    );
    if (rows.length === 0) throw notFound('No viewing history for this title');

    const targets: HistoryEntry[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const key = `${row.season ?? -1}:${row.episode ?? -1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const latest = row;
      targets.push({
        mediaType: row.media_type,
        tmdbId: row.tmdb_id,
        season: row.season,
        episode: row.episode,
        eventType: latest.event_type,
        watched: latest.event_type === 'finish' || latest.event_type === 'watched',
        inProgress: isPlayerEvent(latest.event_type),
        progress: progressOf(latest.position_seconds, latest.duration_seconds),
        playheadSeconds: latest.position_seconds,
        durationSeconds: latest.duration_seconds,
        plays: rows.filter((item) => (item.season ?? -1) === (row.season ?? -1) && (item.episode ?? -1) === (row.episode ?? -1)).length,
        firstSeenAt: latest.occurred_at,
        lastWatchedAt: latest.occurred_at,
        source: latest.source,
        sessionId: latest.session_id,
      });
    }

    return {
      mediaType,
      tmdbId,
      targets,
      events: rows.map(rowToEvent),
    };
  }

  // ------------------------------------------------------------- media state

  async setDismissed(profileId: string, target: MediaTarget, dismissed: boolean): Promise<void> {
    const now = nowIso(this.now());
    await this.db.execute(
      `INSERT INTO media_state (profile_id, media_type, tmdb_id, dismissed, dismissed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, media_type, tmdb_id) DO UPDATE SET
         dismissed = excluded.dismissed,
         dismissed_at = excluded.dismissed_at,
         updated_at = excluded.updated_at`,
      [profileId, target.mediaType, target.tmdbId, dismissed ? 1 : 0, dismissed ? now : null, now],
    );
  }

  async isDismissed(profileId: string, target: MediaTarget): Promise<boolean> {
    const row = await this.db.queryOne<{ dismissed: number }>(
      'SELECT dismissed FROM media_state WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?',
      [profileId, target.mediaType, target.tmdbId],
    );
    return row?.dismissed === 1;
  }

  /** Removes the dismissal flag for a title (used when it is re-added). */
  async clearDismissal(profileId: string, target: MediaTarget): Promise<void> {
    await this.setDismissed(profileId, target, false);
  }

  // ---------------------------------------------------------------- helpers

  private async createSessionRow(
    profileId: string,
    target: MediaTarget,
    input: {
      startedAt: string;
      positionSeconds: number;
      deviceId: string | null;
      source: string;
    },
  ): Promise<ViewingSession> {
    const id = randomId('vws');
    await this.db.execute(
      `INSERT INTO viewing_sessions
         (id, profile_id, device_id, media_type, tmdb_id, season, episode,
          started_at, last_event_at, position_seconds, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        profileId,
        input.deviceId,
        target.mediaType,
        target.tmdbId,
        target.season,
        target.episode,
        input.startedAt,
        input.startedAt,
        input.positionSeconds,
        input.source,
      ],
    );
    return this.requireSession(profileId, id);
  }

  private async requireSession(profileId: string, sessionId: string): Promise<ViewingSession> {
    const row = await this.db.queryOne<SessionRow>(
      'SELECT * FROM viewing_sessions WHERE id = ? AND profile_id = ?',
      [sessionId, profileId],
    );
    if (!row) throw notFound('Viewing session not found');
    return rowToSession(row);
  }

  private async applySessionUpdate(
    sessionId: string,
    eventType: ViewingEventType,
    occurredAt: string,
    position: number | null,
    duration: number | null,
  ): Promise<void> {
    const sets = ['last_event_at = ?'];
    const params: Array<string | number> = [occurredAt];

    if (position !== null) {
      sets.push('position_seconds = ?');
      params.push(position);
    }
    if (duration !== null) {
      sets.push('duration_seconds = ?');
      params.push(duration);
    }
    if (eventType === 'finish' || eventType === 'watched') {
      sets.push('finished = 1', 'ended_at = ?');
      params.push(occurredAt);
    } else if (eventType === 'unwatched') {
      sets.push('finished = 0', 'ended_at = ?');
      params.push(occurredAt);
    } else if (eventType === 'stop') {
      sets.push('ended_at = ?');
      params.push(occurredAt);
    }

    params.push(sessionId);
    await this.db.execute(`UPDATE viewing_sessions SET ${sets.join(', ')} WHERE id = ?`, params);
  }
}

/**
 * Latest event per media target for one profile. The `?` is the profile id and
 * is always the first parameter of any statement using this CTE.
 */
const LATEST_EVENTS_CTE = `
WITH ranked AS (
  SELECT e.*, ROW_NUMBER() OVER (
      PARTITION BY e.media_type, e.tmdb_id, COALESCE(e.season, -1), COALESCE(e.episode, -1)
      ORDER BY e.occurred_at DESC, e.recorded_at DESC, e.rowid DESC
    ) AS rn
    FROM viewing_events e
   WHERE e.profile_id = ?
),
latest AS (SELECT * FROM ranked WHERE rn = 1)
`;

export { LATEST_EVENTS_CTE };

function validateTarget(input: {
  mediaType: MediaType;
  tmdbId: string;
  season?: number | null;
  episode?: number | null;
}): MediaTarget {
  if (!MEDIA_TYPES.includes(input.mediaType)) throw badRequest('mediaType must be movie or series');
  const tmdbId = String(input.tmdbId ?? '').trim();
  if (!/^[A-Za-z0-9:_-]{1,64}$/.test(tmdbId)) {
    throw badRequest('tmdbId must be 1-64 characters of letters, digits, :, _ or -');
  }
  const season = input.season ?? null;
  const episode = input.episode ?? null;
  if (season !== null && (!Number.isInteger(season) || season < 0)) {
    throw badRequest('season must be a non-negative integer');
  }
  if (episode !== null && (!Number.isInteger(episode) || episode < 0)) {
    throw badRequest('episode must be a non-negative integer');
  }
  if (input.mediaType === 'movie' && (season !== null || episode !== null)) {
    throw badRequest('Movies cannot have season or episode numbers');
  }
  if (input.mediaType === 'series' && episode !== null && season === null) {
    throw badRequest('An episode requires a season number');
  }
  return mediaTarget({ mediaType: input.mediaType, tmdbId, season, episode });
}

function validateEventType(value: string): ViewingEventType {
  if (!VIEWING_EVENT_TYPES.includes(value as ViewingEventType)) {
    throw badRequest(`eventType must be one of: ${VIEWING_EVENT_TYPES.join(', ')}`);
  }
  return value as ViewingEventType;
}

function validateSource(value: string): ViewingEventSource {
  if (!VIEWING_EVENT_SOURCES.includes(value as ViewingEventSource)) {
    throw badRequest(`source must be one of: ${VIEWING_EVENT_SOURCES.join(', ')}`);
  }
  return value as ViewingEventSource;
}

export function isPlayerEvent(eventType: ViewingEventType): boolean {
  return !['watched', 'unwatched'].includes(eventType);
}

export function progressOf(position: number | null, duration: number | null): number | null {
  if (position === null || duration === null || duration <= 0) return null;
  return Math.min(1, Math.max(0, position / duration));
}

function rowToEvent(row: EventRow): ViewingEvent {
  return {
    id: row.id,
    profileId: row.profile_id,
    sessionId: row.session_id,
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    season: row.season,
    episode: row.episode,
    eventType: row.event_type,
    positionSeconds: row.position_seconds,
    durationSeconds: row.duration_seconds,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    source: row.source,
    deviceId: row.device_id,
    payload: row.payload ? safeParse(row.payload) : null,
  };
}

function rowToHistoryEntry(row: EventRow & { plays?: number; first_seen?: string }): HistoryEntry {
  const watched = row.event_type === 'finish' || row.event_type === 'watched';
  return {
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    season: row.season,
    episode: row.episode,
    eventType: row.event_type,
    watched,
    inProgress: isPlayerEvent(row.event_type),
    progress: progressOf(row.position_seconds, row.duration_seconds),
    playheadSeconds: row.position_seconds,
    durationSeconds: row.duration_seconds,
    plays: Number(row.plays ?? 1),
    firstSeenAt: row.first_seen ?? row.occurred_at,
    lastWatchedAt: row.occurred_at,
    source: row.source,
    sessionId: row.session_id,
  };
}

function rowToSession(row: SessionRow): ViewingSession {
  return {
    id: row.id,
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    season: row.season,
    episode: row.episode,
    startedAt: row.started_at,
    lastEventAt: row.last_event_at,
    endedAt: row.ended_at,
    positionSeconds: row.position_seconds,
    durationSeconds: row.duration_seconds,
    finished: row.finished === 1,
    source: row.source,
  };
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
