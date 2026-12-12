import type { Database } from '../db/types.js';
import { badRequest } from '../util/errors.js';
import { nowIso } from '../util/time.js';
import type { MediaType } from '../types.js';

interface RatingRow {
  profile_id: string;
  media_type: MediaType;
  tmdb_id: string;
  season: number;
  episode: number;
  rating: number;
  rated_at: string;
}

export interface Rating {
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  rating: number;
  ratedAt: string;
}

export interface RatingTarget {
  mediaType: MediaType;
  tmdbId: string;
  season?: number | null;
  episode?: number | null;
}

export interface Favorite {
  mediaType: MediaType;
  tmdbId: string;
  createdAt: string;
}

const NOT_APPLICABLE = -1;

/**
 * Ratings are per title, or per episode when season/episode are supplied.
 * Ratings and favorites are mutable metadata, unlike viewing history.
 */
export class RatingsService {
  constructor(private readonly db: Database) {}

  async setRating(profileId: string, target: RatingTarget, rating: number): Promise<Rating> {
    const normalized = normalizeTarget(target);
    if (!Number.isFinite(rating) || rating < 0.5 || rating > 10) {
      throw badRequest('rating must be between 0.5 and 10');
    }
    const rounded = Math.round(rating * 2) / 2;
    const ratedAt = nowIso();

    await this.db.execute(
      `INSERT INTO ratings (profile_id, media_type, tmdb_id, season, episode, rating, rated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, media_type, tmdb_id, season, episode) DO UPDATE SET
         rating = excluded.rating,
         rated_at = excluded.rated_at`,
      [profileId, normalized.mediaType, normalized.tmdbId, normalized.season, normalized.episode, rounded, ratedAt],
    );
    return { ...normalized, season: fromSentinel(normalized.season), episode: fromSentinel(normalized.episode), rating: rounded, ratedAt };
  }

  async removeRating(profileId: string, target: RatingTarget): Promise<boolean> {
    const normalized = normalizeTarget(target);
    const changed = await this.db.execute(
      'DELETE FROM ratings WHERE profile_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
      [profileId, normalized.mediaType, normalized.tmdbId, normalized.season, normalized.episode],
    );
    return changed > 0;
  }

  async getRating(profileId: string, target: RatingTarget): Promise<Rating | null> {
    const normalized = normalizeTarget(target);
    const row = await this.db.queryOne<RatingRow>(
      `SELECT * FROM ratings
        WHERE profile_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?`,
      [profileId, normalized.mediaType, normalized.tmdbId, normalized.season, normalized.episode],
    );
    return row ? rowToRating(row) : null;
  }

  async listRatings(
    profileId: string,
    options: { mediaType?: MediaType; limit: number; offset: number },
  ): Promise<{ items: Rating[]; total: number; limit: number; offset: number; hasMore: boolean }> {
    const filters = ['profile_id = ?'];
    const params: Array<string | number> = [profileId];
    if (options.mediaType) {
      filters.push('media_type = ?');
      params.push(options.mediaType);
    }
    const where = filters.join(' AND ');

    const rows = await this.db.query<RatingRow>(
      `SELECT * FROM ratings WHERE ${where} ORDER BY rated_at DESC LIMIT ? OFFSET ?`,
      [...params, options.limit, options.offset],
    );
    const totalRow = await this.db.queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM ratings WHERE ${where}`, params);
    const total = Number(totalRow?.total ?? 0);
    return {
      items: rows.map(rowToRating),
      total,
      limit: options.limit,
      offset: options.offset,
      hasMore: options.offset + rows.length < total,
    };
  }

  // -------------------------------------------------------------- favorites

  async addFavorite(profileId: string, target: { mediaType: MediaType; tmdbId: string }): Promise<Favorite> {
    const mediaType = validateMediaType(target.mediaType);
    const tmdbId = validateId(target.tmdbId);
    const createdAt = nowIso();
    await this.db.execute(
      `INSERT INTO favorites (profile_id, media_type, tmdb_id, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(profile_id, media_type, tmdb_id) DO NOTHING`,
      [profileId, mediaType, tmdbId, createdAt],
    );
    const row = await this.db.queryOne<{ media_type: MediaType; tmdb_id: string; created_at: string }>(
      'SELECT media_type, tmdb_id, created_at FROM favorites WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?',
      [profileId, mediaType, tmdbId],
    );
    return { mediaType: row?.media_type ?? mediaType, tmdbId: row?.tmdb_id ?? tmdbId, createdAt: row?.created_at ?? createdAt };
  }

  async removeFavorite(profileId: string, target: { mediaType: MediaType; tmdbId: string }): Promise<boolean> {
    const mediaType = validateMediaType(target.mediaType);
    const tmdbId = validateId(target.tmdbId);
    const changed = await this.db.execute('DELETE FROM favorites WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?', [
      profileId,
      mediaType,
      tmdbId,
    ]);
    return changed > 0;
  }

  async isFavorite(profileId: string, target: { mediaType: MediaType; tmdbId: string }): Promise<boolean> {
    const row = await this.db.queryOne<{ tmdb_id: string }>(
      'SELECT tmdb_id FROM favorites WHERE profile_id = ? AND media_type = ? AND tmdb_id = ?',
      [profileId, target.mediaType, target.tmdbId],
    );
    return Boolean(row);
  }

  async listFavorites(
    profileId: string,
    options: { limit: number; offset: number },
  ): Promise<{ items: Favorite[]; total: number; limit: number; offset: number; hasMore: boolean }> {
    const rows = await this.db.query<{ media_type: MediaType; tmdb_id: string; created_at: string }>(
      'SELECT media_type, tmdb_id, created_at FROM favorites WHERE profile_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [profileId, options.limit, options.offset],
    );
    const totalRow = await this.db.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM favorites WHERE profile_id = ?',
      [profileId],
    );
    const total = Number(totalRow?.total ?? 0);
    return {
      items: rows.map((row) => ({ mediaType: row.media_type, tmdbId: row.tmdb_id, createdAt: row.created_at })),
      total,
      limit: options.limit,
      offset: options.offset,
      hasMore: options.offset + rows.length < total,
    };
  }
}

interface NormalizedTarget {
  mediaType: MediaType;
  tmdbId: string;
  season: number;
  episode: number;
}

function normalizeTarget(target: RatingTarget): NormalizedTarget {
  const mediaType = validateMediaType(target.mediaType);
  const tmdbId = validateId(target.tmdbId);
  const season = target.season ?? null;
  const episode = target.episode ?? null;
  if (mediaType === 'movie' && (season !== null || episode !== null)) {
    throw badRequest('Movies cannot have season or episode numbers');
  }
  if (episode !== null && season === null) throw badRequest('An episode rating requires a season');
  return {
    mediaType,
    tmdbId,
    season: season ?? NOT_APPLICABLE,
    episode: episode ?? NOT_APPLICABLE,
  };
}

function validateMediaType(value: MediaType): MediaType {
  if (value !== 'movie' && value !== 'series') throw badRequest('mediaType must be movie or series');
  return value;
}

function validateId(value: string): string {
  const id = String(value ?? '').trim();
  if (!/^[A-Za-z0-9:_-]{1,64}$/.test(id)) throw badRequest('tmdbId is invalid');
  return id;
}

function fromSentinel(value: number): number | null {
  return value === NOT_APPLICABLE ? null : value;
}

function rowToRating(row: RatingRow): Rating {
  return {
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    season: fromSentinel(row.season),
    episode: fromSentinel(row.episode),
    rating: row.rating,
    ratedAt: row.rated_at,
  };
}
