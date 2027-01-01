import { themes, services, genres as catalogGenres, type DiscoverOptions } from './catalogs.js';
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
  voteCount: number | null;
  popularity: number | null;
  /** Genre names when the source lists them (discover, trending, search, find). */
  genres?: string[];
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

  async providers(type: MediaType, region: string) {
    const {value} = await this.cached('providers:'+type+':'+region, async () => {
      const body = await this.request('/watch/providers/'+(type==='movie'?'movie':'tv'), {watch_region:region});
      return (Array.isArray(body?.results) ? body.results : []).flatMap(row => {
        const id = String(asRecord(row)?.provider_id);
        return Object.hasOwn(services,id) ? [[id,services[id]]] : [];
      });
    });
    return value ?? [];
  }

  private async keywordIds(words: string[]) {
    const ids: string[] = [];
    for (const word of words) {
      const {value} = await this.cached('keyword:'+word, async () => {
        const data = await this.request('/search/keyword',{query:word});
        const list = Array.isArray(data?.results) ? data.results : [];
        const match = list.map(asRecord).find(r=>String(r?.name).toLowerCase()===word.toLowerCase());
        return numberValue(match?.id) || 0;
      });
      if(value) ids.push(String(value));
    }
    return ids.join('|');
  }

  async discover(type: MediaType, sort: string, genre: string, page: number, opts: DiscoverOptions) {
    const movie = type === 'movie', kind = movie ? 'movie' : 'tv';
    const date = movie ? 'primary_release_date' : 'first_air_date';
    const {catalog,years,cap,region,keyword} = opts;
    const theme = themes[catalog];
    const recent = catalog==='recent', trending = catalog==='trending';
    const rating = Math.max(opts.rating,catalog==='top_rated'?7:0);
    const now = this.options.now?.() ?? new Date();
    const today = now.toISOString().slice(0,10);
    const lower = years.startsWith('y') ? Number(years.slice(1)) : Number(years) || 0;
    const upper = years==='old' ? 1979 : lower ? lower+(years.startsWith('y')?0:9) : 0;
    const key = JSON.stringify(['discover-v4',type,sort,genre,page,opts]);
    const {value,cached} = await this.cached(key, async () => {
      const params: Record<string,string> = {page:String(page)};
      if(!trending){
        params.include_adult='false';
        params.sort_by=sort==='rating'?'vote_average.desc':sort==='newest'?date+'.desc':sort==='oldest'?date+'.asc':'popularity.desc';
        const votes = voteFloor(type, rating, sort, recent);
        if(votes) params['vote_count.gte']=String(votes);
        if(rating) params['vote_average.gte']=String(rating);
        if(genre) params.with_genres=genre;
        if(lower) params[date+'.gte']=lower+'-01-01';
        params[date+'.lte']=upper && upper<now.getFullYear()?upper+'-12-31':today;
        if(recent) params[date+'.gte']=new Date(now.getTime()-120*86400000).toISOString().slice(0,10);
        if(catalog==='greek') params.with_original_language='el';
        if(catalog==='documentaries') params.with_genres='99';
        if(catalog==='limited') Object.assign(params,{with_type:'2',with_status:'3'});
        if(catalog.startsWith('service-')) Object.assign(params,{watch_region:region,with_watch_providers:catalog.slice(8),with_watch_monetization_types:'flatrate'});
        if(theme || keyword) {
          params.with_keywords=await this.keywordIds(theme?.words || [keyword]);
          if(theme) params.with_genres='99|10764';
        }
      }
      const body = (theme || keyword) && !params.with_keywords ? null :
        await this.request(trending?'/trending/'+kind+'/week':'/discover/'+kind,params);
      const results: MetadataSearchResult[] = [];
      const ratingVotes = rating ? voteFloor(type, rating, '', false) : 0;
      const add = (entry: MetadataSearchResult) => {
        if((lower && (entry.year||0)<lower) || (upper && (!entry.year||entry.year>upper)) || (entry.voteAverage||0)<rating) return;
        if(ratingVotes && (entry.voteCount||0)<ratingVotes) return;
        if(!results.some(r=>r.tmdbId===entry.tmdbId)) results.push(entry);
      };
      if(theme && page===1) {
        for(let i=0;i<theme.ids.length;i+=4) {
          const picks=await Promise.all(theme.ids.slice(i,i+4).map(id=>this.findByExternalId(id).catch(()=>null)));
          for(const pick of picks) for(const entry of pick?.results||[]) if(entry.mediaType===type) add(entry);
        }
      }
      const rows = Array.isArray(body?.results)?body.results:[];
      const mapped=rows.map(asRecord).flatMap(r=>r && !r.adult && numberValue(r.id) ? [toSearchResult(r,type)] : []);
      if(catalog==='limited') {
        for(let i=0;i<mapped.length;i+=4){
          const group=mapped.slice(i,i+4);
          const details=await Promise.all(group.map(e=>this.details(type,e.tmdbId)));
          group.forEach((entry,index)=>{
            const seasons=details[index]?.seasons.filter(s=>s.seasonNumber>0) || [];
            const count=seasons[0]?.episodeCount ?? 0;
            if(seasons.length===1 && count>=2 && count<=cap) add(entry);
          });
        }
      } else mapped.forEach(add);
      if(theme || trending) {
        if(sort==='rating') results.sort((a,b)=>weightedRating(b)-weightedRating(a));
        if(sort==='newest'||sort==='oldest') results.sort((a,b)=>((a.year||0)-(b.year||0))*(sort==='oldest'?1:-1));
      }
      return {results,pages:Math.min(500,numberValue(body?.total_pages)||1)};
    });
    return {...value,cached};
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

  /** A TMDB response as sent, for Explore. */
  async raw(path: string, params: Record<string, string> = {}, cache = true): Promise<Record<string, unknown> | null> {
    if (!cache) return this.request(path, params);
    return (await this.cached('raw:' + path + '?' + new URLSearchParams(params), () => this.request(path, params))).value;
  }

  /** Caches a value built from uncached requests under `key`. */
  async cachedValue<T>(key: string, loader: () => Promise<T | null>): Promise<T | null> {
    return (await this.cached(key, loader)).value;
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
    voteCount: numberValue(record.vote_count),
    popularity: numberValue(record.popularity),
    genres: genreNames(mediaType, record.genre_ids),
  };
}

const GENRE_NAMES: Record<MediaType, Map<number, string>> = {
  movie: new Map(catalogGenres.movie.map(([id, name]) => [Number(id), name])),
  series: new Map(catalogGenres.series.map(([id, name]) => [Number(id), name])),
};

/** TMDB discover rows carry `genre_ids`; map them to the genre names the player uses. */
function genreNames(mediaType: MediaType, ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const table = GENRE_NAMES[mediaType];
  return ids
    .map((id) => table.get(Number(id)))
    .filter((name): name is string => Boolean(name));
}

/**
 * Minimum TMDB vote count for an audience-rating filter. A plain vote_average
 * threshold lets a handful of votes put obscure titles at 8+, so the floor
 * grows with the requested rating and is stricter for movies than for series.
 */
function voteFloor(type: MediaType, rating: number, sort: string, recent: boolean): number {
  const movie = type === 'movie';
  let votes = 0;
  if (rating >= 8) votes = movie ? 1000 : 300;
  else if (rating >= 7) votes = movie ? 500 : 150;
  else if (rating >= 6) votes = movie ? 300 : 80;
  if (sort === 'rating') votes = Math.max(votes, recent ? 20 : movie ? 1000 : 300);
  else if (sort === 'newest') votes = Math.max(votes, recent ? 3 : 10);
  else if (sort === 'oldest') votes = Math.max(votes, 20);
  return votes;
}

/** IMDb-style weighted score used to rank theme/trending lists by quality. */
function weightedRating(entry: MetadataSearchResult): number {
  const votes = entry.voteCount || 0, average = entry.voteAverage || 0;
  const minimum = entry.mediaType === 'movie' ? 1000 : 300;
  return votes > 0 ? (votes / (votes + minimum)) * average + (minimum / (votes + minimum)) * 6.5 : average;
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
