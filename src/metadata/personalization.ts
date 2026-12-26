import type { Database } from '../db/types.js';
import type { MediaType } from '../types.js';
import type { MetadataDetails, MetadataSearchResult } from './service.js';

/**
 * Discover personalization for the browser player, ported from AtlasMedia
 * Player's Personalization.kt: "Best match" scores titles by the genres they
 * share with what the profile finished watching recently (a series counts once
 * any episode is finished). Every fact comes from metadata; a title without a
 * fact simply has none, and the player counts it as missing data.
 */

/** A recently finished title. */
export interface Seed {
  id: string;
  name: string;
  genres: string[];
}

/** `score` 0 means nothing in common; `title` and `genres` then stay empty. */
export interface Match {
  score: number;
  title: string;
  genres: string[];
}

export const SEEDS = 12;

/** One spelling for the various genre names, so "Sci-Fi" matches "Sci-Fi & Fantasy". */
export function canonical(genre: string): string[] {
  return genre
    .split('&')
    .map((part) => {
      const g = part.trim().toLowerCase();
      if (g === 'sci-fi' || g === 'science fiction') return 'science fiction';
      if (g === 'reality-tv') return 'reality';
      return g;
    })
    .filter((part) => part.length > 0);
}

/** `seeds` newest first; a newer title counts for more. */
export function match(id: string, genres: string[], seeds: Seed[]): Match {
  const own = new Set(genres.flatMap(canonical));
  let score = 0;
  let best = 0;
  let title = '';
  let shared: string[] = [];
  seeds.forEach((seed, rank) => {
    if (seed.id === id || own.size === 0) return;
    const other = new Set(seed.genres.flatMap(canonical));
    const common = genres.filter((genre) => canonical(genre).some((part) => other.has(part)));
    if (common.length === 0) return;
    let overlap = 0;
    for (const genre of own) if (other.has(genre)) overlap++;
    const union = new Set([...own, ...other]).size;
    const value = overlap / union / (1 + rank * 0.15);
    score += value;
    if (value > best) {
      best = value;
      title = seed.name;
      shared = common.slice(0, 2);
    }
  });
  return { score, title, genres: shared };
}

/** "ended" or "ongoing" from a series' production status; null when unknown. */
export function completion(status: string | null | undefined): 'ended' | 'ongoing' | null {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'ended':
    case 'canceled':
    case 'cancelled':
      return 'ended';
    case 'continuing':
    case 'returning series':
    case 'in production':
    case 'planned':
      return 'ongoing';
    default:
      return null;
  }
}

/** Released seasons in a full metadata record (specials excluded). */
export function seasonsCount(
  seasons: ReadonlyArray<{ seasonNumber: number; airDate?: string | null }>,
  now: number = Date.now(),
): number | null {
  const released = new Set<number>();
  for (const season of seasons) {
    if (!(season.seasonNumber > 0)) continue;
    if (season.airDate) {
      const time = Date.parse(season.airDate);
      if (!Number.isNaN(time) && time > now) continue;
    }
    released.add(season.seasonNumber);
  }
  return released.size > 0 ? released.size : null;
}

/** A Discover card as the browser player receives it. */
export interface DiscoverCard extends MetadataSearchResult {
  genres?: string[];
  /** Minutes: a movie's runtime, or a series' usual episode length. */
  runtime?: number;
  seasons?: number;
  completion?: 'ended' | 'ongoing';
  watched?: boolean;
  score?: number;
  similarTo?: string;
  sharedGenres?: string[];
}

export interface PersonalizeDeps {
  db: Database;
  metadata: { details(mediaType: MediaType, tmdbId: string): Promise<MetadataDetails | null> };
  now?: () => Date;
}

const WATCHED_EVENTS = "('finish', 'watched')";

/** Runs `fn` over `items` with at most `limit` in flight, keeping their order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Adds per-profile facts to one Discover page: `watched`, the "Best match"
 * `score` (and `similarTo`/`sharedGenres`), and with `detail` the runtime,
 * season count and completion of each title. `history` is `'none'` until the
 * profile has finished something, so the player can show catalog order.
 */
export async function personalizeDiscover(
  deps: PersonalizeDeps,
  profileId: string,
  type: MediaType,
  results: MetadataSearchResult[],
  options: { detail: boolean },
): Promise<{ results: DiscoverCard[]; history: 'ok' | 'none' }> {
  const cards: DiscoverCard[] = results.map((entry) => ({ ...entry }));

  const watched = new Set<string>();
  const ids = cards.map((card) => card.tmdbId);
  if (ids.length > 0) {
    const rows = await deps.db.query<{ tmdb_id: string }>(
      `SELECT DISTINCT tmdb_id FROM latest_viewing_events
        WHERE profile_id = ? AND media_type = ? AND event_type IN ${WATCHED_EVENTS}
          AND tmdb_id IN (${ids.map(() => '?').join(', ')})`,
      [profileId, type, ...ids],
    );
    for (const row of rows) watched.add(String(row.tmdb_id));
  }

  const seedRows = await deps.db.query<{ media_type: MediaType; tmdb_id: string }>(
    `SELECT media_type, tmdb_id, MAX(occurred_at) AS watched_at
       FROM latest_viewing_events
      WHERE profile_id = ? AND event_type IN ${WATCHED_EVENTS}
      GROUP BY media_type, tmdb_id
      ORDER BY watched_at DESC, tmdb_id DESC
      LIMIT ?`,
    [profileId, SEEDS],
  );
  const seedDetails = await mapLimit(seedRows, 5, (row) =>
    deps.metadata.details(row.media_type, String(row.tmdb_id)).catch(() => null),
  );
  const seeds: Seed[] = [];
  seedRows.forEach((row, index) => {
    const details = seedDetails[index];
    const genres = details?.genres ?? [];
    if (genres.length > 0) seeds.push({ id: `${row.media_type}:${row.tmdb_id}`, name: details!.title, genres });
  });

  if (options.detail && cards.length > 0) {
    const now = (deps.now?.() ?? new Date()).getTime();
    const details = await mapLimit(cards, 5, (card) =>
      deps.metadata.details(type, card.tmdbId).catch(() => null),
    );
    cards.forEach((card, index) => {
      const d = details[index];
      if (!d) return;
      if (!card.genres?.length && d.genres?.length) card.genres = d.genres;
      if (d.runtimeMinutes && d.runtimeMinutes > 0) card.runtime = Math.round(d.runtimeMinutes);
      if (type === 'series') {
        const count = seasonsCount(d.seasons ?? [], now);
        if (count !== null) card.seasons = count;
        const done = completion(d.status);
        if (done) card.completion = done;
      }
    });
  }

  for (const card of cards) {
    card.watched = watched.has(card.tmdbId);
    const found = match(`${type}:${card.tmdbId}`, card.genres ?? [], seeds);
    card.score = found.score;
    if (found.score > 0) {
      card.similarTo = found.title;
      card.sharedGenres = found.genres;
    }
  }

  return { results: cards, history: seeds.length > 0 ? 'ok' : 'none' };
}
