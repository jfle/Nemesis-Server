import type { ServerConfig } from '../config.js';
import type { Database } from '../db/types.js';
import type { HistoryService } from '../history/service.js';
import type { LibraryService } from '../library/service.js';
import type { MetadataSearchResult, MetadataService } from '../metadata/service.js';
import type { RatingsService } from '../ratings/service.js';
import { notFound } from '../util/errors.js';
import { randomId } from '../util/ids.js';
import { nowIso } from '../util/time.js';
import type { MediaType, NewViewingEvent } from '../types.js';
import { base64ToBytes } from '../util/base64.js';

export interface ImportOptions {
  /** Target library; defaults to the profile's default library. */
  libraryId?: string;
  /** Counts only, without writing anything. Makes no TMDB lookups. */
  dryRun?: boolean;
  /** Overrides `config.importTmdbLookupLimit` for this run. */
  tmdbLookupLimit?: number;
}

export interface ImportResult {
  jobId: string | null;
  libraryId: string;
  dryRun: boolean;
  itemsAdded: number;
  itemsUpdated: number;
  itemsSkipped: number;
  /** Items stored under a TMDB id instead of their Stremio id. */
  itemsMatched: number;
  /** Items whose TMDB lookup ran but returned no match for the media type. */
  itemsUnmatched: number;
  eventsImported: number;
  eventsSkipped: number;
  ratingsImported: number;
  warnings: string[];
  startedAt: string;
  finishedAt: string;
}

interface StremioMeta {
  id: string;
  type: string;
  name: string;
  poster: string | null;
  background: string | null;
  overview: string | null;
  year: number | null;
  runtime: number | null;
  genres: string[];
  imdbId: string | null;
  state: Record<string, unknown> | null;
}

type EventDraft = Omit<NewViewingEvent, 'mediaType' | 'tmdbId'>;

/** Warnings are capped so a huge export cannot bloat the job row. */
const MAX_WARNINGS = 25;

/**
 * One-way Stremio datastore import.
 *
 * The native API stays the source of truth: this only reads a Stremio export
 * and writes AtlasMedia library items, viewing events and ratings. Re-importing
 * the same file is idempotent because imported events get deterministic ids.
 */
export class StremioImportService {
  constructor(
    private readonly db: Database,
    private readonly config: ServerConfig,
    private readonly library: LibraryService,
    private readonly history: HistoryService,
    private readonly ratings: RatingsService,
    private readonly metadata: MetadataService,
  ) {}

  /**
   * Fills in the IMDb id of library items known only by TMDB id (titles a
   * Stremio TMDB addon added, or items past the import's lookup limit).
   * Players key titles by IMDb id and skip items without one, so these were
   * missing from the library on the TV. Looks up at most `limit` items per
   * call; items TMDB has no IMDb id for are left as they are.
   */
  async backfillImdbIds(limit = 100): Promise<{ checked: number; updated: number }> {
    if (!this.metadata.enabled) return { checked: 0, updated: 0 };
    const rows = await this.db.query<{ id: string; media_type: MediaType; tmdb_id: string; external_ids: string | null }>(
      `SELECT id, media_type, tmdb_id, external_ids FROM library_items
        WHERE removed_at IS NULL
          AND (external_ids IS NULL OR external_ids NOT LIKE '%"imdb":"tt%')
          AND tmdb_id NOT LIKE 'tt%'
        ORDER BY updated_at DESC LIMIT ?`,
      [limit],
    );
    let updated = 0;
    for (const row of rows) {
      if (!/^\d+$/.test(row.tmdb_id)) continue;
      let imdb: string | undefined;
      try {
        imdb = (await this.metadata.details(row.media_type, row.tmdb_id))?.externalIds.imdb;
      } catch {
        continue;
      }
      if (!imdb || !/^tt\d+$/.test(imdb)) continue;
      let current: Record<string, string> = {};
      try {
        current = row.external_ids ? (JSON.parse(row.external_ids) as Record<string, string>) : {};
      } catch {
        current = {};
      }
      const next = { ...current, tmdb: current.tmdb ?? row.tmdb_id, imdb };
      await this.db.execute('UPDATE library_items SET external_ids = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(next),
        nowIso(),
        row.id,
      ]);
      updated += 1;
    }
    return { checked: rows.length, updated };
  }

  async importDatastore(profileId: string, payload: unknown, options: ImportOptions = {}): Promise<ImportResult> {
    const startedAt = nowIso();
    const dryRun = options.dryRun === true;
    const warnings: string[] = [];

    const libraryId = options.libraryId ?? (await this.defaultLibraryId(profileId));
    const metas = extractMetas(payload, warnings);
    const watchedMap = extractWatchedMap(payload);
    const ratingEntries = extractRatings(payload);
    const ratingScale = detectRatingScale(ratingEntries);

    // Stremio records watched *episodes* as a compressed bitfield in
    // `state.watched`, which is meaningless without Cinemeta's ordered
    // episode list. Decode those up front (batched, public catalog, no
    // credentials and no writes, so dry runs stay write-free while their
    // counts include bitfield episodes).
    const decodedByMetaId = await this.decodeWatchedBitfields(metas, warnings);

    let jobId: string | null = null;
    if (!dryRun) {
      jobId = randomId('imp');
      await this.db.execute(
        `INSERT INTO import_jobs (id, profile_id, source, status, library_id, created_at)
         VALUES (?, ?, 'stremio', 'running', ?, ?)`,
        [jobId, profileId, libraryId, startedAt],
      );
    }

    // Only live (uncached) TMDB answers consume the budget, so a re-import is
    // cheap even with a small limit.
    const budget = {
      remaining: options.tmdbLookupLimit ?? this.config.importTmdbLookupLimit,
      warned: false,
    };
    // Stremio id -> canonical id actually written, so history and ratings land
    // on the same target as the library item even after a TMDB match.
    const identities = new Map<string, string>();

    const result: ImportResult = {
      jobId,
      libraryId,
      dryRun,
      itemsAdded: 0,
      itemsUpdated: 0,
      itemsSkipped: 0,
      itemsMatched: 0,
      itemsUnmatched: 0,
      eventsImported: 0,
      eventsSkipped: 0,
      ratingsImported: 0,
      warnings,
      startedAt,
      finishedAt: startedAt,
    };

    try {
      for (const meta of metas) {
        const mediaType = mapMediaType(meta.type);
        if (!mediaType) {
          result.itemsSkipped += 1;
          if (warnings.length < MAX_WARNINGS) warnings.push(`Skipped unsupported Stremio type "${meta.type}" for ${meta.id}`);
          continue;
        }

        const drafts = buildEventDrafts(meta, mediaType, warnings, decodedByMetaId.get(meta.id));
        if (dryRun) {
          // A dry run makes no TMDB calls, so it can only validate the
          // Stremio id itself; a real run re-checks the resolved identity.
          if (!isValidItemId(meta.id)) {
            result.itemsSkipped += 1;
            if (warnings.length < MAX_WARNINGS) warnings.push(`Skipped ${meta.id}: id is not a valid AtlasMedia item id`);
            continue;
          }
          result.itemsAdded += 1;
          result.eventsImported += drafts.length;
          continue;
        }

        const resolved = await this.resolveIdentity(meta, mediaType, budget, warnings);

        // Look the row up under both ids: an item imported before TMDB was
        // configured is stored under `tt…`, and must be updated rather than
        // duplicated once matching starts working.
        const existing = await this.findItem(profileId, libraryId, mediaType, [resolved.tmdbId, meta.id]);
        // Once written, an item's identity is stable even if a later lookup
        // disagrees; changing it would orphan history and split the library.
        const identity = existing?.tmdbId ?? resolved.tmdbId;
        // One malformed Stremio addon id must not abort the whole batch:
        // library, history and ratings all reject ids outside this pattern.
        if (!isValidItemId(identity)) {
          result.itemsSkipped += 1;
          if (warnings.length < MAX_WARNINGS) warnings.push(`Skipped ${meta.id}: id is not a valid AtlasMedia item id`);
          continue;
        }
        identities.set(meta.id, identity);
        if (identity !== meta.id) result.itemsMatched += 1;
        else if (resolved.attempted) result.itemsUnmatched += 1;

        const externalIds: Record<string, string> = {};
        if (meta.imdbId) externalIds.imdb = meta.imdbId;
        if (/^\d+$/.test(identity)) externalIds.tmdb = identity;

        const match = resolved.match;
        // Sanitise the two fields addItem range-checks, rather than letting
        // one eccentric export value abort the import: over-long titles are
        // truncated, and out-of-range years are dropped (TMDB's year, when
        // present and in range, still fills the gap).
        const title = meta.name.trim().slice(0, 300) || identity;
        const year =
          meta.year !== null && meta.year >= 1800 && meta.year <= 3000
            ? meta.year
            : match && match.year !== null && match.year >= 1800 && match.year <= 3000
              ? match.year
              : null;
        const item = await this.library.addItem(profileId, libraryId, {
          mediaType,
          tmdbId: identity,
          title,
          year,
          poster: meta.poster ?? match?.poster ?? null,
          background: meta.background ?? match?.background ?? null,
          overview: meta.overview ?? match?.overview ?? null,
          runtimeMinutes: mediaType === 'movie' ? meta.runtime : null,
          genres: meta.genres,
          externalIds,
        });
        if (existing) result.itemsUpdated += 1;
        else result.itemsAdded += 1;

        for (const draft of drafts) {
          // Deliberately excludes the import timestamp so re-running the same
          // export does not create duplicate history rows.
          const eventId = await this.history.deterministicEventId([
            profileId,
            mediaType,
            item.tmdbId,
            String(draft.season ?? -1),
            String(draft.episode ?? -1),
            draft.eventType,
            String(draft.positionSeconds ?? -1),
          ]);
          await this.history.appendEvent(profileId, {
            ...draft,
            mediaType,
            tmdbId: item.tmdbId,
            id: eventId,
            source: 'import',
          });
          result.eventsImported += 1;
        }
      }

      // Episode-level watched map keyed by Stremio video id.
      for (const [videoId, watched] of watchedMap) {
        if (!watched) continue;
        const parsed = parseVideoId(videoId);
        if (!parsed) {
          result.eventsSkipped += 1;
          continue;
        }
        const entry = metas.find((meta) => meta.id === parsed.seriesId);
        if (!entry) {
          result.eventsSkipped += 1;
          continue;
        }
        const seriesId = identities.get(parsed.seriesId) ?? parsed.seriesId;
        if (!isValidItemId(seriesId)) {
          result.eventsSkipped += 1;
          continue;
        }
        if (dryRun) {
          result.eventsImported += 1;
          continue;
        }
        const eventId = await this.history.deterministicEventId([
          profileId,
          'series',
          seriesId,
          String(parsed.season),
          String(parsed.episode),
          'watched',
        ]);
        await this.history.appendEvent(profileId, {
          mediaType: 'series',
          tmdbId: seriesId,
          season: parsed.season,
          episode: parsed.episode,
          eventType: 'watched',
          occurredAt: startedAt,
          source: 'import',
          id: eventId,
        });
        result.eventsImported += 1;
      }

      for (const entry of ratingEntries) {
        const mapped = entry.mediaType ? entry : { ...entry, mediaType: inferMediaType(entry.id, metas) };
        if (!mapped.mediaType) {
          result.warnings.push(`Skipped rating for unknown title ${entry.id}`);
          continue;
        }
        const value = entry.rating * ratingScale;
        if (!Number.isFinite(value) || value < 0.5 || value > 10) {
          result.eventsSkipped += 1;
          continue;
        }
        const targetId = identities.get(entry.id) ?? entry.id;
        if (!isValidItemId(targetId)) {
          if (warnings.length < MAX_WARNINGS) result.warnings.push(`Skipped rating for ${entry.id}: id is not a valid AtlasMedia item id`);
          continue;
        }
        if (dryRun) {
          result.ratingsImported += 1;
          continue;
        }
        await this.ratings.setRating(profileId, { mediaType: mapped.mediaType, tmdbId: targetId }, value);
        result.ratingsImported += 1;
      }

      result.finishedAt = nowIso();
      if (jobId) {
        await this.db.execute(
          `UPDATE import_jobs SET status = 'completed', stats = ?, finished_at = ? WHERE id = ?`,
          [JSON.stringify(result), result.finishedAt, jobId],
        );
      }
      return result;
    } catch (error) {
      result.finishedAt = nowIso();
      if (jobId) {
        await this.db.execute(
          `UPDATE import_jobs SET status = 'failed', error = ?, stats = ?, finished_at = ? WHERE id = ?`,
          [error instanceof Error ? error.message : 'unknown error', JSON.stringify(result), result.finishedAt, jobId],
        );
      }
      throw error;
    }
  }

  async listJobs(profileId: string, limit = 20): Promise<
    Array<{ id: string; source: string; status: string; libraryId: string | null; stats: unknown; error: string | null; createdAt: string; finishedAt: string | null }>
  > {
    const rows = await this.db.query<{
      id: string;
      source: string;
      status: string;
      library_id: string | null;
      stats: string | null;
      error: string | null;
      created_at: string;
      finished_at: string | null;
    }>(
      'SELECT id, source, status, library_id, stats, error, created_at, finished_at FROM import_jobs WHERE profile_id = ? ORDER BY created_at DESC LIMIT ?',
      [profileId, limit],
    );
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      status: row.status,
      libraryId: row.library_id,
      stats: row.stats ? safeParse(row.stats) : null,
      error: row.error,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    }));
  }

  /**
   * Decodes the watched-episode bitfield of every series meta that has one,
   * keyed by Stremio meta id. Unavailable Cinemeta lists, malformed fields
   * and anchor mismatches degrade to the pre-bitfield behaviour (last
   * played episode only) with a warning, never to a failed import.
   */
  private async decodeWatchedBitfields(
    metas: StremioMeta[],
    warnings: string[],
  ): Promise<Map<string, DecodedBitfield>> {
    const output = new Map<string, DecodedBitfield>();
    const candidates = metas.filter(
      (meta) =>
        mapMediaType(meta.type) === 'series' &&
        typeof meta.state?.watched === 'string' &&
        meta.state.watched.trim() !== '',
    );
    if (!candidates.length) return output;

    const imdbIds = [
      ...new Set(candidates.map((meta) => imdbIdForMeta(meta)).filter((id): id is string => id !== null)),
    ];
    const videosBySeries = imdbIds.length ? await this.metadata.seriesVideoIds(imdbIds) : new Map<string, string[]>();

    for (const meta of candidates) {
      const serialized = meta.state?.watched;
      if (typeof serialized !== 'string') continue;
      const imdbId = imdbIdForMeta(meta);
      const decoded = await decodeWatchedBitfield(serialized, imdbId ? videosBySeries.get(imdbId) : undefined);
      output.set(meta.id, decoded);
      if (decoded.malformed) {
        if (warnings.length < MAX_WARNINGS) {
          warnings.push(`Series ${meta.id}: could not decode watched bitfield; only last-played episode imported where available`);
        }
      } else if (decoded.hasWatchedBits && !decoded.anchorFound) {
        if (warnings.length < MAX_WARNINGS) {
          warnings.push(
            `Series ${meta.id}: watched bitfield could not be aligned with the Cinemeta episode list; only last-played episode imported where available`,
          );
        }
      }
    }
    return output;
  }

  private async defaultLibraryId(profileId: string): Promise<string> {
    const row = await this.db.queryOne<{ id: string }>(
      'SELECT id FROM libraries WHERE profile_id = ? ORDER BY is_default DESC, created_at LIMIT 1',
      [profileId],
    );
    if (!row) throw notFound('Profile has no library to import into');
    return row.id;
  }

  /** First candidate id that already exists in the library wins. */
  private async findItem(
    profileId: string,
    libraryId: string,
    mediaType: MediaType,
    ids: string[],
  ): Promise<{ id: string; tmdbId: string } | null> {
    for (const id of [...new Set(ids)].filter(Boolean)) {
      // listItems already filters by profile ownership; a targeted lookup keeps
      // import counts honest about inserts vs updates.
      const row = await this.db.queryOne<{ id: string; tmdb_id: string }>(
        `SELECT i.id, i.tmdb_id FROM library_items i
          JOIN libraries l ON l.id = i.library_id
         WHERE l.profile_id = ? AND i.library_id = ? AND i.media_type = ? AND i.tmdb_id = ?`,
        [profileId, libraryId, mediaType, id],
      );
      if (row) return { id: row.id, tmdbId: row.tmdb_id };
    }
    return null;
  }

  /**
   * Chooses the id an imported item is stored under.
   *
   * Stremio export items are keyed by IMDb ids (`tt…`) while the native API
   * uses TMDB ids, so a plain import cannot share ratings or history with an
   * item added natively. Resolving through `/find` fixes that and warms the
   * metadata cache. Anything unresolved keeps its Stremio id: an import must
   * never fail because TMDB is down or unconfigured.
   */
  private async resolveIdentity(
    meta: StremioMeta,
    mediaType: MediaType,
    budget: { remaining: number; warned: boolean },
    warnings: string[],
  ): Promise<{ tmdbId: string; match: MetadataSearchResult | null; attempted: boolean }> {
    const prefixed = /^tmdb:(\d+)$/.exec(meta.id);
    if (prefixed) return { tmdbId: prefixed[1]!, match: null, attempted: false };

    if (!/^tt\d+$/.test(meta.id) || !this.metadata.enabled) {
      return { tmdbId: meta.id, match: null, attempted: false };
    }
    if (budget.remaining <= 0) {
      if (!budget.warned) {
        budget.warned = true;
        warnings.push('TMDB lookup limit reached; remaining items keep their Stremio ids');
      }
      return { tmdbId: meta.id, match: null, attempted: false };
    }

    let lookup: { results: MetadataSearchResult[]; cached: boolean };
    try {
      lookup = await this.metadata.findByExternalId(meta.id);
    } catch (error) {
      if (warnings.length < MAX_WARNINGS) {
        warnings.push(
          `TMDB lookup failed for ${meta.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      return { tmdbId: meta.id, match: null, attempted: false };
    }

    if (!lookup.cached) budget.remaining -= 1;

    const match = lookup.results.find((entry) => entry.mediaType === mediaType && entry.tmdbId) ?? null;
    if (!match) {
      if (warnings.length < MAX_WARNINGS) warnings.push(`No TMDB ${mediaType} match for ${meta.id}`);
      return { tmdbId: meta.id, match: null, attempted: true };
    }
    return { tmdbId: match.tmdbId, match, attempted: true };
  }
}

function extractMetas(payload: unknown, warnings: string[]): StremioMeta[] {
  const root = asRecord(payload);
  if (!root) {
    warnings.push('Import payload is not a JSON object');
    return [];
  }

  const candidates: unknown[] = [];
  const library = root.library;
  if (Array.isArray(library)) candidates.push(...library);
  else if (asRecord(library) && Array.isArray((library as Record<string, unknown>).metas)) {
    candidates.push(...((library as Record<string, unknown>).metas as unknown[]));
  }
  if (Array.isArray(root.metas)) candidates.push(...root.metas);
  if (candidates.length === 0) {
    warnings.push('No Stremio library entries were found in the payload');
    return [];
  }

  const metas: StremioMeta[] = [];
  for (const entry of candidates) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = stringValue(record._id) ?? stringValue(record.id);
    if (!id) continue;
    const type = stringValue(record.type) ?? 'movie';

    const yearRaw = record.year ?? record.releaseInfo;
    const year = typeof yearRaw === 'number' ? yearRaw : Number.parseInt(String(yearRaw ?? ''), 10);

    const genresRaw = record.genres ?? record.genre;
    const genres = Array.isArray(genresRaw)
      ? genresRaw.filter((value): value is string => typeof value === 'string')
      : typeof genresRaw === 'string'
        ? genresRaw.split(',').map((value) => value.trim()).filter(Boolean)
        : [];

    const runtimeRaw = record.runtime;
    const runtime =
      typeof runtimeRaw === 'number'
        ? runtimeRaw
        : typeof runtimeRaw === 'string'
          ? Number.parseInt(runtimeRaw, 10)
          : null;

    const state = asRecord(record.state);
    // IMDb identity: the meta id itself when tt-keyed, otherwise the series
    // part of the last-played video id (TMDB-addon metas are keyed tmdb:…
    // while their playback state still records tt… video ids). Stored on
    // the item as externalIds.imdb so TMDB resolution can use it later.
    let imdbId = id.startsWith('tt') ? id.split(':')[0] ?? null : null;
    if (!imdbId && state) {
      const videoId = stringValue(state.video_id) ?? stringValue(state.videoId);
      const parsedVideoId = videoId ? parseVideoId(videoId) : null;
      if (parsedVideoId && /^tt\d+$/.test(parsedVideoId.seriesId)) imdbId = parsedVideoId.seriesId;
    }

    metas.push({
      id,
      type,
      name: stringValue(record.name) ?? id,
      poster: stringValue(record.poster),
      background: stringValue(record.background) ?? stringValue(record.logo),
      overview: stringValue(record.description) ?? stringValue(record.overview),
      year: Number.isFinite(year) ? year : null,
      runtime: runtime !== null && Number.isFinite(runtime) ? runtime : null,
      genres,
      imdbId,
      state,
    });
  }
  return metas;
}

function extractWatchedMap(payload: unknown): Map<string, boolean> {
  const output = new Map<string, boolean>();
  const root = asRecord(payload);
  if (!root) return output;
  const watched = asRecord(root.watched);
  if (!watched) return output;

  for (const [videoId, value] of Object.entries(watched)) {
    if (typeof value === 'boolean') output.set(videoId, value);
    else if (typeof value === 'number') output.set(videoId, value > 0);
    else if (asRecord(value)) {
      const record = value as Record<string, unknown>;
      const flag = record.watched ?? record.timesWatched ?? record.offset;
      output.set(videoId, typeof flag === 'number' ? flag > 0 : Boolean(flag));
    }
  }
  return output;
}

function extractRatings(payload: unknown): Array<{ id: string; rating: number; mediaType?: MediaType }> {
  const root = asRecord(payload);
  if (!root) return [];
  const raw = root.ratings ?? asRecord(root.library)?.ratings;
  const output: Array<{ id: string; rating: number; mediaType?: MediaType }> = [];

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const record = asRecord(entry);
      if (!record) continue;
      const id = stringValue(record._id) ?? stringValue(record.id);
      const rating = typeof record.rating === 'number' ? record.rating : Number(record.rating);
      if (!id || !Number.isFinite(rating)) continue;
      const mediaType = mapMediaType(stringValue(record.type) ?? '');
      output.push(mediaType ? { id, rating, mediaType } : { id, rating });
    }
  } else if (asRecord(raw)) {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      const rating = typeof value === 'number' ? value : Number(asRecord(value)?.rating);
      if (!Number.isFinite(rating)) continue;
      output.push({ id, rating });
    }
  }
  return output;
}

function detectRatingScale(entries: Array<{ rating: number }>): number {
  if (entries.length === 0) return 1;
  const max = Math.max(...entries.map((entry) => entry.rating));
  return max <= 5 ? 2 : 1;
}

/**
 * The IMDb id to fetch Cinemeta videos for: the meta's own tt… id, or — for
 * metas keyed by another addon's id (e.g. `tmdb:246461`, whose playback
 * state still records tt… video ids) — the series part of `state.video_id`.
 */
function imdbIdForMeta(meta: StremioMeta): string | null {
  if (meta.imdbId && /^tt\d+$/.test(meta.imdbId)) return meta.imdbId;
  if (!meta.state) return null;
  const videoId = stringValue(meta.state.video_id) ?? stringValue(meta.state.videoId);
  if (!videoId) return null;
  const parsed = parseVideoId(videoId);
  return parsed && /^tt\d+$/.test(parsed.seriesId) ? parsed.seriesId : null;
}

interface DecodedBitfield {
  episodes: Array<{ season: number; episode: number }>;
  /** Whether the anchor video was located in the supplied episode list. */
  anchorFound: boolean;
  /** The serialized field could not be parsed or inflated at all. */
  malformed: boolean;
  /** Any watched bit set within the anchored range, before alignment. */
  hasWatchedBits: boolean;
}

/**
 * Decodes a Stremio watched bitfield (`{anchorVideoId}:{anchorLength}:{base64(zlib(bytes))}`,
 * bits LSB-first) against Cinemeta's ordered video list, realigning by the
 * anchor exactly like stremio-core's `WatchedBitField::construct_with_videos`:
 * if episodes were prepended (e.g. specials added later), bits shift so the
 * anchor video keeps its watched state. Mirrors upstream behaviour,
 * including returning no episodes when the anchor is not in the list.
 */
async function decodeWatchedBitfield(
  serialized: string,
  videoIds: string[] | undefined,
): Promise<DecodedBitfield> {
  const malformed: DecodedBitfield = { episodes: [], anchorFound: false, malformed: true, hasWatchedBits: false };
  const components = serialized.split(':');
  if (components.length < 3) return malformed;
  const packed = components.pop() ?? '';
  const anchorLength = Number(components.pop() ?? '');
  const anchorVideo = components.join(':');
  if (!Number.isInteger(anchorLength) || anchorLength < 0) return malformed;

  let bytes: Uint8Array;
  try {
    bytes = await inflateZlib(base64ToBytes(packed.replace(/\s/g, '')));
  } catch {
    return malformed;
  }
  const bit = (index: number): boolean =>
    index >= 0 && index < anchorLength && (((bytes[index >> 3] ?? 0) >> (index & 7)) & 1) === 1;

  let hasWatchedBits = false;
  for (let index = 0; index < Math.min(anchorLength, bytes.length * 8); index += 1) {
    if (bit(index)) {
      hasWatchedBits = true;
      break;
    }
  }
  if (!hasWatchedBits) return { episodes: [], anchorFound: true, malformed: false, hasWatchedBits: false };
  if (!videoIds?.length) return { episodes: [], anchorFound: false, malformed: false, hasWatchedBits: true };

  // Anchor alignment follows stremio-core (locate the anchor video), with
  // one extension: metas keyed by a non-IMDb id (e.g. `tmdb:…`) carry
  // anchors in their own id format, which will never literally occur in a
  // Cinemeta (tt…) list. Fall back to matching the anchor's season/episode.
  let anchorIndex = videoIds.indexOf(anchorVideo);
  if (anchorIndex < 0) {
    const parsedAnchor = parseVideoId(anchorVideo);
    if (parsedAnchor) {
      anchorIndex = videoIds.findIndex((videoId) => {
        const parsed = parseVideoId(videoId);
        return parsed !== null && parsed.season === parsedAnchor.season && parsed.episode === parsedAnchor.episode;
      });
    }
  }
  if (anchorIndex < 0) return { episodes: [], anchorFound: false, malformed: false, hasWatchedBits: true };

  const offset = anchorLength - anchorIndex - 1;
  const episodes: Array<{ season: number; episode: number }> = [];
  for (let index = 0; index < videoIds.length; index += 1) {
    if (!bit(index + offset)) continue;
    const parsed = parseVideoId(videoIds[index]!);
    if (parsed) episodes.push({ season: parsed.season, episode: parsed.episode });
  }
  return { episodes, anchorFound: true, malformed: false, hasWatchedBits: true };
}

/** Inflates zlib data in Node and Workers (Web Streams), with a Node fallback. */
async function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const ctor = (
    globalThis as unknown as {
      DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).DecompressionStream;
  if (ctor) {
    const stream = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new ctor('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const zlib = await import('node:zlib');
  return zlib.inflateSync(bytes);
}

function buildEventDrafts(
  meta: StremioMeta,
  mediaType: MediaType,
  warnings: string[],
  decoded?: DecodedBitfield,
): EventDraft[] {
  const state = meta.state;
  if (!state) return [];

  const occurredAt = normalizeTimestamp(state.lastWatched ?? state.mtime ?? undefined);
  const duration = secondsFromMs(state.duration);
  const position = secondsFromMs(state.timeOffset);
  const watched =
    truthy(state.watched) ||
    (typeof state.timesWatched === 'number' && state.timesWatched > 0) ||
    state.flaggedWatched === true ||
    (typeof state.flaggedWatched === 'number' && state.flaggedWatched > 0);
  // Evidence of actual playback, as opposed to state Stremio creates merely
  // for a saved/opened series (all counters zero, lastWatched still bumps).
  const playbackObserved =
    (typeof state.timeWatched === 'number' && state.timeWatched > 0) ||
    (typeof state.overallTimeWatched === 'number' && state.overallTimeWatched > 0);

  if (mediaType === 'movie') {
    if (watched) {
      return [{ eventType: 'watched', positionSeconds: duration ?? position, durationSeconds: duration, occurredAt }];
    }
    if (position !== null && position > 0) {
      if (duration !== null && duration > 0 && position >= duration * 0.95) {
        return [{ eventType: 'watched', positionSeconds: duration, durationSeconds: duration, occurredAt }];
      }
      return [{ eventType: 'progress', positionSeconds: position, durationSeconds: duration, occurredAt }];
    }
    return [];
  }

  const episode = episodeFromState(state);
  const decodedEpisodes = decoded?.episodes ?? [];

  // Decoded bitfield: one watched event per watched episode. The current
  // episode special-cases resume state so a mid-episode rewatch stays a
  // progress event instead of a second, conflicting watched event.
  if (decodedEpisodes.length > 0) {
    const drafts: EventDraft[] = [];
    for (const ep of decodedEpisodes) {
      const isCurrent = episode !== null && episode.season === ep.season && episode.episode === ep.episode;
      if (
        isCurrent &&
        position !== null &&
        position > 0 &&
        !(duration !== null && duration > 0 && position >= duration * 0.95)
      ) {
        drafts.push({
          eventType: 'progress',
          season: ep.season,
          episode: ep.episode,
          positionSeconds: position,
          durationSeconds: duration,
          occurredAt,
        });
      } else if (isCurrent) {
        drafts.push({
          eventType: 'watched',
          season: ep.season,
          episode: ep.episode,
          positionSeconds: duration ?? position,
          durationSeconds: duration,
          occurredAt,
        });
      } else {
        drafts.push({ eventType: 'watched', season: ep.season, episode: ep.episode, occurredAt });
      }
    }
    const currentDecoded =
      episode !== null && decodedEpisodes.some((ep) => ep.season === episode.season && ep.episode === episode.episode);
    if (episode && !currentDecoded && position !== null && position > 0) {
      if (duration !== null && duration > 0 && position >= duration * 0.95) {
        drafts.push({
          eventType: 'watched',
          season: episode.season,
          episode: episode.episode,
          positionSeconds: duration,
          durationSeconds: duration,
          occurredAt,
        });
      } else {
        drafts.push({
          eventType: 'progress',
          season: episode.season,
          episode: episode.episode,
          positionSeconds: position,
          durationSeconds: duration,
          occurredAt,
        });
      }
    } else if (episode && !currentDecoded && watched) {
      drafts.push({
        eventType: 'watched',
        season: episode.season,
        episode: episode.episode,
        positionSeconds: duration ?? position,
        durationSeconds: duration,
        occurredAt,
      });
    }
    return drafts;
  }

  if (!episode) {
    if (watched || decoded?.hasWatchedBits) {
      // Series marked watched without an episode reference: record it at the
      // series level rather than guessing which episode.
      return [{ eventType: 'watched', occurredAt }];
    }
    return [];
  }

  if (watched) {
    return [
      {
        eventType: 'watched',
        season: episode.season,
        episode: episode.episode,
        positionSeconds: duration ?? position,
        durationSeconds: duration,
        occurredAt,
      },
    ];
  }
  if (position !== null && position > 0) {
    if (duration !== null && duration > 0 && position >= duration * 0.95) {
      return [
        {
          eventType: 'watched',
          season: episode.season,
          episode: episode.episode,
          positionSeconds: duration,
          durationSeconds: duration,
          occurredAt,
        },
      ];
    }
    return [
      {
        eventType: 'progress',
        season: episode.season,
        episode: episode.episode,
        positionSeconds: position,
        durationSeconds: duration,
        occurredAt,
      },
    ];
  }
  // Bitfield present but undecodable/unanchored: the last-played episode is
  // still known, so recover at least that one watched event.
  if (decoded?.hasWatchedBits) {
    return [
      {
        eventType: 'watched',
        season: episode.season,
        episode: episode.episode,
        positionSeconds: duration ?? position,
        durationSeconds: duration,
        occurredAt,
      },
    ];
  }
  if (playbackObserved && warnings.length < 25) {
    warnings.push(`Series ${meta.id} has state but no watched or progress information; no history imported for it`);
  }
  return [];
}

function episodeFromState(state: Record<string, unknown>): { season: number; episode: number } | null {
  const videoId = stringValue(state.video_id) ?? stringValue(state.videoId);
  if (videoId) {
    const parsed = parseVideoId(videoId);
    if (parsed) return { season: parsed.season, episode: parsed.episode };
  }
  const season = typeof state.season === 'number' ? state.season : Number(state.season);
  const episode = typeof state.episode === 'number' ? state.episode : Number(state.episode);
  // (0, 0) is Stremio's untouched placeholder state, not a real episode.
  if (Number.isInteger(season) && Number.isInteger(episode) && season >= 0 && episode >= 0 && !(season === 0 && episode === 0)) {
    return { season, episode };
  }
  return null;
}

export function parseVideoId(videoId: string): { seriesId: string; season: number; episode: number } | null {
  // Season/episode are the last two components: the series id itself may
  // contain ':' (e.g. `tmdb:246461:1:1`), so parse from the right.
  const parts = videoId.split(':');
  if (parts.length < 3) return null;
  const season = Number.parseInt(parts[parts.length - 2] ?? '', 10);
  const episode = Number.parseInt(parts[parts.length - 1] ?? '', 10);
  const seriesId = parts.slice(0, -2).join(':');
  if (!seriesId || !Number.isInteger(season) || !Number.isInteger(episode)) return null;
  if (season < 0 || episode < 0) return null;
  // Stremio writes season 0 / episode 0 as the default placeholder in
  // untouched state; real specials are 0:1 and up.
  if (season === 0 && episode === 0) return null;
  return { seriesId, season, episode };
}

function mapMediaType(value: string): MediaType | null {
  if (value === 'movie') return 'movie';
  if (value === 'series') return 'series';
  return null;
}

function inferMediaType(id: string, metas: StremioMeta[]): MediaType | null {
  const entry = metas.find((meta) => meta.id === id || meta.id.startsWith(`${id}:`));
  if (!entry) return null;
  return mapMediaType(entry.type);
}

/** Stremio stores milliseconds; convert anything that looks like ms. */
function secondsFromMs(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return numeric > 100_000 ? Math.round(numeric / 1000) : Math.round(numeric);
}

function normalizeTimestamp(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return new Date(numeric < 1e12 ? numeric * 1000 : numeric).toISOString();
  }
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

/** Same pattern the library, history and ratings validators enforce. */
function isValidItemId(id: string): boolean {
  return /^[A-Za-z0-9:_-]{1,64}$/.test(id.trim());
}

function truthy(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return ['true', '1', 'yes', 'watched'].includes(value.toLowerCase());
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
