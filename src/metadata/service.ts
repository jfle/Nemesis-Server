import type { ServerConfig } from '../config.js';
import type { Database } from '../db/types.js';
import { badGateway, notFound, serviceUnavailable, tooManyRequests } from '../util/errors.js';
import type { FetchLike } from '../util/fetch.js';
import { addSeconds, isPast, nowIso } from '../util/time.js';
import type { MediaType } from '../types.js';

const IMAGE_BASE = 'https://image.tmdb.org/t/p';

export interface MetadataSearchResult {
  tmdbId: string;
  mediaType: MediaType;
  title: string;
  originalTitle: string | null;
  year: number | null;
  poster: string | null;
  background: string | null;
  overview: string | null;
  voteAverage: number | null;
  popularity: number | null;
}

export interface MetadataDetails extends MetadataSearchResult {
  runtimeMinutes: number | null;
  genres: string[];
  status: string | null;
  tagline: string | null;
  backdrop: string | null;
  /** Top-billed cast (name + character + headshot), billing order. */
  cast: Array<{ name: string; character: string | null; profile: string | null }>;
  /** Movie directors, or series creators for TV titles. */
  directors: string[];
  countries: string[];
  externalIds: Record<string, string>;
  seasons: Array<{ seasonNumber: number; name: string | null; episodeCount: number | null; poster: string | null; airDate: string | null }>;
}

export interface MetadataOptions {
  fetch?: FetchLike;
  now?: () => Date;
}

interface TmdbRecord {
  [key: string]: unknown;
}

/**
 * Server-side TMDB enrichment with a SQLite/D1 cache.
 *
 * The cache keeps the server usable when TMDB is slow or rate limited, and it
 * keeps the API key on the server. When no credentials are configured the
 * service reports itself as disabled instead of failing requests silently.
 */
export class MetadataService {
  constructor(
    private readonly db: Database,
    private readonly config: ServerConfig,
    private readonly options: MetadataOptions = {},
  ) {}

  get enabled(): boolean {
    return Boolean(this.config.tmdbReadToken || this.config.tmdbApiKey);
  }

  async discover(type: MediaType, sort: 'popular' | 'rated' | 'recent', genre: string, page: number) {
    const movie = type === 'movie';
    const date = movie ? 'primary_release_date' : 'first_air_date';
    const key = ['discover', type, sort, genre, page].join(':');
    const { value, cached } = await this.cached(key, async () => {
      const body = await this.request(movie ? '/discover/movie' : '/discover/tv', {
        include_adult: 'false', page: String(page),
        sort_by: sort === 'recent' ? date + '.desc' : sort === 'rated' ? 'vote_average.desc' : 'popularity.desc',
        [date + '.lte']: new Date().toISOString().slice(0, 10),
        ...(sort === 'rated' ? { 'vote_count.gte': '200' } : {}),
        ...(genre ? { with_genres: genre } : {}),
      });
      const results: MetadataSearchResult[] = [];
      for (const raw of Array.isArray(body?.results) ? body.results : []) {
        const record = asRecord(raw);
        if (record && !record.adult && numberValue(record.id)) results.push(toSearchResult(record, type));
      }
      return { results, pages: Math.min(500, numberValue(body?.total_pages) || 1) };
    });
    return { ...value, cached };
  }

  async search(
    query: string,
    type: 'movie' | 'series' | 'multi' = 'multi',
    limit = 20,
  ): Promise<{ results: MetadataSearchResult[]; cached: boolean }> {
    const trimmed = query.trim();
    if (!trimmed) return { results: [], cached: false };
    const cacheKey = `search:${type}:${trimmed.toLowerCase()}:${limit}`;

    const { value, cached } = await this.cached<MetadataSearchResult[]>(cacheKey, async () => {
      const path = type === 'multi' ? '/search/multi' : type === 'movie' ? '/search/movie' : '/search/tv';
      const body = await this.request(path, { query: trimmed, include_adult: 'false' });
      if (!body) return [];
      const results = Array.isArray(body.results) ? body.results : [];
      const mapped: MetadataSearchResult[] = [];
      for (const entry of results) {
        const record = asRecord(entry);
        if (!record) continue;
        const mediaType = normalizeMediaType(record.media_type ?? (type === 'series' ? 'tv' : type));
        if (!mediaType) continue;
        mapped.push(toSearchResult(record, mediaType));
      }
      return mapped.slice(0, limit);
    });

    return { results: value ?? [], cached };
  }

  async details(mediaType: MediaType, tmdbId: string): Promise<MetadataDetails | null> {
    const id = String(tmdbId).trim();
    if (!id) return null;
    // v2: payload gained backdrop/cast/directors/countries/profile fields;
    // older cached entries lack them and must not be served.
    const cacheKey = `details:v2:${mediaType}:${id}`;
    const { value } = await this.cached<MetadataDetails>(cacheKey, async () => {
      // Imported Stremio items are keyed by IMDb id, so accept those directly.
      const resolvedId = await this.resolveTmdbId(mediaType, id);
      const path =
        mediaType === 'movie' ? `/movie/${encodeURIComponent(resolvedId)}` : `/tv/${encodeURIComponent(resolvedId)}`;
      const body = await this.request(path, { append_to_response: 'external_ids,credits' });
      if (!body) return null;
      return toDetails(body, mediaType, resolvedId);
    });
    // Cached payloads from before the `imdb` alias carry only TMDB's `imdb_id`.
    return value ? { ...value, externalIds: withImdbAlias(value.externalIds) } : value;
  }

  async season(seriesId: string, seasonNumber: number): Promise<{
    seasonNumber: number;
    name: string | null;
    overview: string | null;
    poster: string | null;
    episodes: Array<{ episodeNumber: number; name: string | null; overview: string | null; airDate: string | null; runtimeMinutes: number | null; still: string | null; voteAverage: number | null }>;
  } | null> {
    // v2: episodes gained voteAverage; do not serve pre-v2 cached shapes.
    const cacheKey = `season:v2:${seriesId}:${seasonNumber}`;
    const { value } = await this.cached(cacheKey, async () => {
      const resolvedId = await this.resolveTmdbId('series', seriesId);
      const body = await this.request(`/tv/${encodeURIComponent(resolvedId)}/season/${seasonNumber}`, {});
      if (!body) return null;
      const episodes = Array.isArray(body.episodes) ? body.episodes : [];
      return {
        seasonNumber: numberValue(body.season_number) ?? seasonNumber,
        name: stringValue(body.name),
        overview: stringValue(body.overview),
        poster: imageUrl(stringValue(body.poster_path), 'w500'),
        episodes: episodes.map((entry) => {
          const record = asRecord(entry) ?? {};
          return {
            episodeNumber: numberValue(record.episode_number) ?? 0,
            name: stringValue(record.name),
            overview: stringValue(record.overview),
            airDate: stringValue(record.air_date),
            runtimeMinutes: numberValue(record.runtime),
            still: imageUrl(stringValue(record.still_path), 'w300'),
            voteAverage: numberValue(record.vote_average),
          };
        }),
      };
    });
    return value;
  }

  /**
   * Resolves an IMDb (or TVDB) id to TMDB matches, used by importers.
   * `cached` is false only when TMDB was actually queried.
   */
  async findByExternalId(externalId: string): Promise<{ results: MetadataSearchResult[]; cached: boolean }> {
    const id = externalId.trim();
    if (!id) return { results: [], cached: true };
    const source = /^tt\d+$/.test(id) ? 'imdb_id' : 'tvdb_id';
    const cacheKey = `find:${source}:${id}`;
    const { value, cached } = await this.cached<MetadataSearchResult[]>(cacheKey, async () => {
      const body = await this.request(`/find/${encodeURIComponent(id)}`, { external_source: source });
      if (!body) return [];
      const output: MetadataSearchResult[] = [];
      for (const key of ['movie_results', 'tv_results'] as const) {
        const list = Array.isArray(body[key]) ? body[key] : [];
        for (const entry of list) {
          const record = asRecord(entry);
          if (!record) continue;
          const mediaType: MediaType = key === 'movie_results' ? 'movie' : 'series';
          output.push(toSearchResult(record, mediaType));
        }
      }
      return output;
    });
    return { results: value ?? [], cached };
  }

  /**
   * Ordered episode video ids for series, from the public Cinemeta catalog
   * (`GET /catalog/series/video-ids/imdbIds=tt…,tt…`, no credentials).
   * Used to decode Stremio's per-series watched bitfields during import:
   * bit positions are only meaningful against this ordered video list.
   * Batches of 100 ids per request; failures yield a partial/empty map so
   * callers can fall back instead of failing the whole operation.
   */
  async seriesVideoIds(imdbIds: string[]): Promise<Map<string, string[]>> {
    const unique = [...new Set(imdbIds.map((id) => id.trim()).filter((id) => /^tt\d+$/.test(id)))];
    const output = new Map<string, string[]>();
    if (!unique.length) return output;

    const fetchImpl: FetchLike = this.options.fetch ?? ((input, init) => fetch(input, init));
    for (let start = 0; start < unique.length; start += 100) {
      const batch = unique.slice(start, start + 100);
      const url = `${this.config.cinemetaBaseUrl}/catalog/series/video-ids/imdbIds=${batch.map(encodeURIComponent).join(',')}`;
      let body: TmdbRecord | null;
      try {
        const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
        if (!response.ok) continue;
        body = asRecord(await response.json());
      } catch {
        continue;
      }
      if (!body) continue;
      const metas = Array.isArray(body.metasDetailed) ? body.metasDetailed : [];
      for (const entry of metas) {
        const record = asRecord(entry);
        const seriesId = record ? stringValue(record.id) : null;
        if (!seriesId || !Array.isArray(record?.videos)) continue;
        const videoIds: string[] = [];
        for (const video of record.videos) {
          const videoId = typeof video === 'string' ? video : stringValue(asRecord(video)?.id);
          if (videoId) videoIds.push(videoId);
        }
        // Cinemeta already returns season/episode order; sort explicitly so
        // decoding does not depend on the endpoint's ordering guarantees.
        videoIds.sort(compareVideoIds);
        output.set(seriesId, videoIds);
      }
    }
    return output;
  }

  /** Maps an IMDb id to a TMDB id for the requested media type. */
  private async resolveTmdbId(mediaType: MediaType, id: string): Promise<string> {
    if (!/^tt\d+$/.test(id)) return id;
    const { results } = await this.findByExternalId(id);
    const match = results.find((entry) => entry.mediaType === mediaType);
    if (!match?.tmdbId) throw notFound(`No TMDB ${mediaType} match for ${id}`);
    return match.tmdbId;
  }

  // ---------------------------------------------------------------- internals

  private async cached<T>(key: string, loader: () => Promise<T | null>): Promise<{ value: T | null; cached: boolean }> {
    const now = this.options.now?.() ?? new Date();
    const row = await this.db.queryOne<{ payload: string; expires_at: string }>(
      'SELECT payload, expires_at FROM metadata_cache WHERE cache_key = ?',
      [key],
    );
    if (row && !isPast(row.expires_at, nowIso(now))) {
      try {
        return { value: JSON.parse(row.payload) as T, cached: true };
      } catch {
        // Corrupt cache entry: fall through and refresh it.
      }
    }

    const value = await loader();
    if (value !== null) {
      const fetchedAt = nowIso(now);
      const expiresAt = addSeconds(fetchedAt, this.config.metadataCacheTtlSeconds);
      await this.db.execute(
        `INSERT INTO metadata_cache (cache_key, payload, fetched_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`,
        [key, JSON.stringify(value), fetchedAt, expiresAt],
      );
    }
    return { value, cached: false };
  }

  private async request(path: string, params: Record<string, string>): Promise<TmdbRecord | null> {
    if (!this.enabled) throw serviceUnavailable('Metadata enrichment is not configured');

    const url = new URL(`${this.config.tmdbBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('language', 'en-US');

    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.config.tmdbReadToken) {
      headers.authorization = `Bearer ${this.config.tmdbReadToken}`;
    } else if (this.config.tmdbApiKey) {
      url.searchParams.set('api_key', this.config.tmdbApiKey);
    }

    const fetchImpl: FetchLike = this.options.fetch ?? ((input, init) => fetch(input, init));
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), { headers });
    } catch {
      throw badGateway('Could not reach TMDB');
    }

    if (response.status === 404) return null;
    if (response.status === 429) throw tooManyRequests('TMDB rate limit reached');
    if (response.status === 401 || response.status === 403) {
      throw serviceUnavailable('TMDB rejected the configured credentials');
    }
    if (!response.ok) throw badGateway(`TMDB returned HTTP ${response.status}`);

    try {
      const body: unknown = await response.json();
      return asRecord(body);
    } catch {
      throw badGateway('TMDB returned malformed JSON');
    }
  }
}

/** Orders `tt…:season:episode` video ids by season, then episode (stable). */
function compareVideoIds(a: string, b: string): number {
  const partsA = /^[^:]+:(\d+):(\d+)$/.exec(a);
  const partsB = /^[^:]+:(\d+):(\d+)$/.exec(b);
  if (partsA && partsB) {
    const bySeason = Number(partsA[1]) - Number(partsB[1]);
    return bySeason !== 0 ? bySeason : Number(partsA[2]) - Number(partsB[2]);
  }
  if (partsA) return -1;
  if (partsB) return 1;
  return 0;
}

function toSearchResult(record: TmdbRecord, mediaType: MediaType): MetadataSearchResult {
  const title = mediaType === 'movie' ? stringValue(record.title) : stringValue(record.name);
  const original = mediaType === 'movie' ? stringValue(record.original_title) : stringValue(record.original_name);
  const date = mediaType === 'movie' ? stringValue(record.release_date) : stringValue(record.first_air_date);
  return {
    tmdbId: String(numberValue(record.id) ?? ''),
    mediaType,
    title: title ?? original ?? 'Untitled',
    originalTitle: original,
    year: date ? Number(date.slice(0, 4)) || null : null,
    poster: imageUrl(stringValue(record.poster_path), 'w500'),
    background: imageUrl(stringValue(record.backdrop_path), 'w1280'),
    overview: stringValue(record.overview),
    voteAverage: numberValue(record.vote_average),
    popularity: numberValue(record.popularity),
  };
}

function toDetails(record: TmdbRecord, mediaType: MediaType, fallbackId: string): MetadataDetails {
  const base = toSearchResult(record, mediaType);
  const genres = Array.isArray(record.genres)
    ? record.genres.map((entry) => stringValue(asRecord(entry)?.name)).filter((name): name is string => Boolean(name))
    : [];
  const externalIds: Record<string, string> = {};
  const external = asRecord(record.external_ids);
  if (external) {
    for (const [key, value] of Object.entries(external)) {
      if (typeof value === 'string' && value.length > 0) externalIds[key] = value;
    }
  }
  Object.assign(externalIds, withImdbAlias(externalIds));
  const seasons = Array.isArray(record.seasons)
    ? record.seasons.map((entry) => {
        const season = asRecord(entry) ?? {};
        return {
          seasonNumber: numberValue(season.season_number) ?? 0,
          name: stringValue(season.name),
          episodeCount: numberValue(season.episode_count),
          poster: imageUrl(stringValue(season.poster_path), 'w300'),
          airDate: stringValue(season.air_date),
        };
      })
    : [];

  const credits = asRecord(record.credits) ?? {};
  const cast = (Array.isArray(credits.cast) ? credits.cast : [])
    .map((entry, index) => {
      const person = asRecord(entry) ?? {};
      return {
        name: stringValue(person.name) ?? '',
        character: stringValue(person.character),
        profile: imageUrl(stringValue(person.profile_path), 'w185'),
        order: numberValue(person.order) ?? index,
      };
    })
    .filter((person) => person.name.length > 0)
    .sort((a, b) => a.order - b.order)
    .slice(0, 10)
    .map((person) => ({ name: person.name, character: person.character, profile: person.profile }));
  const movieDirectors = [
    ...new Set(
      (Array.isArray(credits.crew) ? credits.crew : [])
        .map((entry) => {
          const person = asRecord(entry);
          return person && person.job === 'Director' ? stringValue(person.name) : null;
        })
        .filter((name): name is string => name !== null),
    ),
  ];
  const creators = (Array.isArray(record.created_by) ? record.created_by : [])
    .map((entry) => stringValue(asRecord(entry)?.name))
    .filter((name): name is string => name !== null);
  const directors = (mediaType === 'movie' ? movieDirectors : creators).slice(0, 5);
  const countriesFromList = (Array.isArray(record.production_countries) ? record.production_countries : [])
    .map((entry) => stringValue(asRecord(entry)?.name))
    .filter((name): name is string => name !== null);
  const countries = countriesFromList.length
    ? countriesFromList
    : (Array.isArray(record.origin_country) ? record.origin_country : []).filter(
        (entry): entry is string => typeof entry === 'string' && entry.length > 0,
      );
  const episodeRuntime = (Array.isArray(record.episode_run_time) ? record.episode_run_time : [])
    .map((value) => numberValue(value))
    .find((value): value is number => value !== null && value > 0);
  const runtime = mediaType === 'movie' ? numberValue(record.runtime) : (episodeRuntime ?? null);

  return {
    ...base,
    tmdbId: base.tmdbId || fallbackId,
    runtimeMinutes: runtime,
    genres,
    status: stringValue(record.status),
    tagline: stringValue(record.tagline),
    backdrop: imageUrl(stringValue(record.backdrop_path), 'w1280'),
    cast,
    directors,
    countries,
    externalIds,
    seasons,
  };
}

function imageUrl(path: string | null, size: string): string | null {
  if (!path) return null;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `${IMAGE_BASE}/${size}${path.startsWith('/') ? '' : '/'}${path}`;
}

function normalizeMediaType(value: unknown): MediaType | null {
  if (value === 'movie') return 'movie';
  if (value === 'tv' || value === 'series') return 'series';
  return null;
}

function asRecord(value: unknown): TmdbRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as TmdbRecord;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * TMDB names the IMDb id `imdb_id`; library items and clients use `imdb`.
 * Adds the `imdb` key (keeping every TMDB key) so both spellings work.
 */
export function withImdbAlias(externalIds: Record<string, string> | undefined): Record<string, string> {
  const ids = { ...(externalIds ?? {}) };
  if (!ids.imdb && typeof ids.imdb_id === 'string' && /^tt\d+$/.test(ids.imdb_id)) ids.imdb = ids.imdb_id;
  return ids;
}
