import type { Database } from '../db/types.js';
import { badRequest, conflict, notFound } from '../util/errors.js';
import { randomId } from '../util/ids.js';
import { nowIso } from '../util/time.js';
import type { HistoryService } from '../history/service.js';
import { parseJsonColumn } from '../db/types.js';
import type {
  LibraryItem,
  LibraryItemState,
  LibrarySummary,
  MediaTarget,
  MediaType,
} from '../types.js';
import { mediaTarget } from '../types.js';

export const LIBRARY_KINDS = ['mixed', 'movie', 'series'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

interface LibraryRow {
  id: string;
  profile_id: string;
  name: string;
  kind: LibraryKind;
  is_default: number;
  created_at: string;
  updated_at: string;
}

interface ItemRow {
  id: string;
  library_id: string;
  media_type: MediaType;
  tmdb_id: string;
  title: string;
  original_title: string | null;
  year: number | null;
  poster: string | null;
  background: string | null;
  overview: string | null;
  runtime_minutes: number | null;
  genres: string | null;
  external_ids: string | null;
  added_at: string;
  updated_at: string;
  removed_at: string | null;
  hidden: number | null;
  no_notif: number | null;
  note: string | null;
  sort_position: number | null;
  latest_event_type: string | null;
  latest_position: number | null;
  latest_duration: number | null;
  latest_occurred_at: string | null;
  series_any_watched: number | null;
  dismissed: number | null;
  dismissed_at: string | null;
}

export interface AddItemInput {
  mediaType: MediaType;
  tmdbId: string;
  title: string;
  originalTitle?: string | null;
  year?: number | null;
  poster?: string | null;
  background?: string | null;
  overview?: string | null;
  runtimeMinutes?: number | null;
  genres?: string[];
  externalIds?: Record<string, string>;
}

export const LIBRARY_ITEM_SORTS = [
  'added_desc',
  'added_asc',
  'updated_desc',
  'title_asc',
  'title_desc',
  'year_desc',
  'year_asc',
  'recently_watched',
] as const;
export type LibraryItemSort = (typeof LIBRARY_ITEM_SORTS)[number];

export interface ListItemsOptions {
  limit: number;
  offset: number;
  includeRemoved?: boolean;
  includeHidden?: boolean;
  /** Case-insensitive substring match on title/original title. */
  search?: string;
  mediaType?: MediaType;
  /** Filter by latest-per-target watched state (any watched episode counts for series). */
  watched?: boolean;
  completedSeries?: string[];
  completed?: boolean;
  /** Case-insensitive substring match on the genres JSON. */
  genre?: string;
  yearMin?: number;
  yearMax?: number;
  sort?: LibraryItemSort;
}

export interface ItemStatePatch {
  hidden?: boolean;
  noNotif?: boolean;
  note?: string | null;
  sortPosition?: number | null;
}

/**
 * Library CRUD plus per-item UI state.
 *
 * `noNotif` is stored as 0/1 in SQLite. Input is normalised to a real boolean
 * at this boundary and never passed through as a number — that was the exact
 * type error this service used to have.
 */
export class LibraryService {
  constructor(
    private readonly db: Database,
    private readonly history: HistoryService,
  ) {}

  // -------------------------------------------------------------- libraries

  async listLibraries(profileId: string): Promise<LibrarySummary[]> {
    const rows = await this.db.query<LibraryRow & { item_count: number | null }>(
      `SELECT l.*, COUNT(i.id) AS item_count
         FROM libraries l
         LEFT JOIN library_items i ON i.library_id = l.id AND i.removed_at IS NULL
        WHERE l.profile_id = ?
        GROUP BY l.id
        ORDER BY l.is_default DESC, l.created_at`,
      [profileId],
    );
    return rows.map(rowToLibrarySummary);
  }

  async getLibrary(profileId: string, libraryId: string): Promise<LibrarySummary> {
    const row = await this.db.queryOne<LibraryRow & { item_count: number | null }>(
      `SELECT l.*, COUNT(i.id) AS item_count
         FROM libraries l
         LEFT JOIN library_items i ON i.library_id = l.id AND i.removed_at IS NULL
        WHERE l.id = ? AND l.profile_id = ?
        GROUP BY l.id`,
      [libraryId, profileId],
    );
    if (!row) throw notFound('Library not found');
    return rowToLibrarySummary(row);
  }

  async createLibrary(profileId: string, input: { name: string; kind?: LibraryKind }): Promise<LibrarySummary> {
    const name = input.name.trim().slice(0, 120);
    if (!name) throw badRequest('name is required');
    const kind = input.kind ?? 'mixed';
    if (!LIBRARY_KINDS.includes(kind)) throw badRequest(`kind must be one of: ${LIBRARY_KINDS.join(', ')}`);

    const existing = await this.db.queryOne<{ id: string }>(
      'SELECT id FROM libraries WHERE profile_id = ? AND name = ?',
      [profileId, name],
    );
    if (existing) throw conflict('A library with that name already exists');

    const now = nowIso();
    const id = randomId('lib');
    await this.db.execute(
      `INSERT INTO libraries (id, profile_id, name, kind, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [id, profileId, name, kind, now, now],
    );
    return this.getLibrary(profileId, id);
  }

  async updateLibrary(
    profileId: string,
    libraryId: string,
    patch: { name?: string; kind?: LibraryKind },
  ): Promise<LibrarySummary> {
    const current = await this.requireLibrary(profileId, libraryId);
    const name = patch.name === undefined ? current.name : patch.name.trim().slice(0, 120);
    if (!name) throw badRequest('name must not be empty');
    const kind = patch.kind ?? current.kind;
    if (!LIBRARY_KINDS.includes(kind)) throw badRequest(`kind must be one of: ${LIBRARY_KINDS.join(', ')}`);

    await this.db.execute('UPDATE libraries SET name = ?, kind = ?, updated_at = ? WHERE id = ? AND profile_id = ?', [
      name,
      kind,
      nowIso(),
      libraryId,
      profileId,
    ]);
    return this.getLibrary(profileId, libraryId);
  }

  async deleteLibrary(profileId: string, libraryId: string): Promise<void> {
    const library = await this.requireLibrary(profileId, libraryId);
    if (library.is_default === 1) throw conflict('The default library cannot be deleted');
    await this.db.execute('DELETE FROM libraries WHERE id = ? AND profile_id = ?', [libraryId, profileId]);
  }

  // ------------------------------------------------------------------ items

  async listItems(profileId: string, libraryId: string, options: ListItemsOptions): Promise<{
    items: LibraryItem[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  }> {
    await this.requireLibrary(profileId, libraryId);
    const filters = ['i.library_id = ?'];
    const filterParams: Array<string | number> = [libraryId];
    if (!options.includeRemoved) filters.push('i.removed_at IS NULL');
    if (!options.includeHidden) filters.push('COALESCE(s.hidden, 0) = 0');
    if (options.mediaType) {
      filters.push('i.media_type = ?');
      filterParams.push(options.mediaType);
    }
    if (options.search) {
      filters.push('(i.title LIKE ? OR i.original_title LIKE ?)');
      const like = `%${options.search}%`;
      filterParams.push(like, like);
    }
    if (options.genre) {
      filters.push('i.genres LIKE ?');
      filterParams.push(`%${options.genre}%`);
    }
    if (options.yearMin !== undefined) {
      filters.push('i.year >= ?');
      filterParams.push(options.yearMin);
    }
    if (options.yearMax !== undefined) {
      filters.push('i.year <= ?');
      filterParams.push(options.yearMax);
    }
    if (options.completedSeries) {
      const completed = `((i.media_type='series' AND i.tmdb_id IN (SELECT value FROM json_each(?)))
        OR (i.media_type='movie' AND EXISTS (SELECT 1 FROM latest_viewing_events e
          WHERE e.profile_id=? AND e.media_type='movie' AND e.tmdb_id=i.tmdb_id
          AND e.season IS NULL AND e.episode IS NULL AND e.event_type IN ('watched','finish'))))`;
      filters.push(options.completed ? completed : 'NOT ' + completed);
      filterParams.push(JSON.stringify(options.completedSeries),profileId);
    }
    if (options.watched !== undefined) {
      const exists = `EXISTS (SELECT 1 FROM latest_viewing_events e
        WHERE e.profile_id = ? AND e.media_type = i.media_type AND e.tmdb_id = i.tmdb_id
          AND e.event_type IN ('watched', 'finish'))`;
      filters.push(options.watched ? exists : `NOT ${exists}`);
      filterParams.push(profileId);
    }
    const where = filters.join(' AND ');
    const orderBy =
      options.sort === 'added_asc'
        ? 'CASE WHEN s.sort_position IS NULL THEN 1 ELSE 0 END, s.sort_position, i.added_at ASC'
        : options.sort === 'updated_desc'
          ? 'i.updated_at DESC, i.added_at DESC'
          : options.sort === 'title_asc'
            ? 'LOWER(i.title) ASC, i.added_at DESC'
            : options.sort === 'title_desc'
              ? 'LOWER(i.title) DESC, i.added_at DESC'
              : options.sort === 'year_desc'
                ? 'i.year IS NULL, i.year DESC, i.added_at DESC'
                : options.sort === 'year_asc'
                  ? 'i.year IS NULL, i.year ASC, i.added_at DESC'
                  : options.sort === 'recently_watched'
                    ? 'lv.latest_occurred_at IS NULL, lv.latest_occurred_at DESC, i.added_at DESC'
                    : 'CASE WHEN s.sort_position IS NULL THEN 1 ELSE 0 END, s.sort_position, i.added_at DESC';

    const rows = await this.db.query<ItemRow>(
      `${ITEM_SELECT} WHERE ${where}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`,
      [profileId, profileId, profileId, ...filterParams, options.limit, options.offset],
    );

    const totalRow = await this.db.queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total
         FROM library_items i
         LEFT JOIN library_item_state s ON s.item_id = i.id
        WHERE ${where}`,
      filterParams,
    );

    const total = Number(totalRow?.total ?? 0);
    return {
      items: rows.map(rowToLibraryItem),
      total,
      limit: options.limit,
      offset: options.offset,
      hasMore: options.offset + rows.length < total,
    };
  }

  /** Items whose metadata or UI state changed since [since] (ISO timestamp); includes removed/hidden items so clients can drop them. */
  async changedItems(profileId: string, libraryId: string, since: string): Promise<LibraryItem[]> {
    await this.requireLibrary(profileId, libraryId);
    const rows = await this.db.query<ItemRow>(
      `${ITEM_SELECT} WHERE i.library_id = ?
         AND (i.updated_at >= ? OR COALESCE(s.updated_at, '') >= ? OR COALESCE(ms.updated_at, '') >= ?)
       ORDER BY i.updated_at DESC`,
      [profileId, profileId, profileId, libraryId, since, since, since],
    );
    return rows.map(rowToLibraryItem);
  }

  async getItem(profileId: string, itemId: string): Promise<LibraryItem> {
    const row = await this.db.queryOne<ItemRow>(
      `${ITEM_SELECT} WHERE i.id = ? AND l.profile_id = ?`,
      [profileId, profileId, profileId, itemId, profileId],
    );
    if (!row) throw notFound('Library item not found');
    return rowToLibraryItem(row);
  }

  async addItem(profileId: string, libraryId: string, input: AddItemInput): Promise<LibraryItem> {
    const library = await this.requireLibrary(profileId, libraryId);
    const target = validateItemInput(input);
    if (library.kind !== 'mixed' && library.kind !== target.mediaType) {
      throw badRequest(`This library only accepts ${library.kind} items`);
    }

    const now = nowIso();
    const existing = await this.db.queryOne<{ id: string }>(
      'SELECT id FROM library_items WHERE library_id = ? AND media_type = ? AND tmdb_id = ?',
      [libraryId, target.mediaType, target.tmdbId],
    );

    if (existing) {
      await this.db.execute(
        `UPDATE library_items
            SET title = ?, original_title = ?, year = ?, poster = ?, background = ?, overview = ?,
                runtime_minutes = ?, genres = ?, external_ids = ?, updated_at = ?, removed_at = NULL
          WHERE id = ?`,
        [
          input.title.trim(),
          input.originalTitle ?? null,
          input.year ?? null,
          input.poster ?? null,
          input.background ?? null,
          input.overview ?? null,
          input.runtimeMinutes ?? null,
          input.genres ? JSON.stringify(input.genres) : null,
          input.externalIds ? JSON.stringify(input.externalIds) : null,
          now,
          existing.id,
        ],
      );
      await this.db.execute('UPDATE libraries SET updated_at = ? WHERE id = ?', [now, libraryId]);
      return this.getItem(profileId, existing.id);
    }

    const id = randomId('itm');
    await this.db.execute(
      `INSERT INTO library_items
         (id, library_id, media_type, tmdb_id, title, original_title, year, poster, background,
          overview, runtime_minutes, genres, external_ids, added_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        libraryId,
        target.mediaType,
        target.tmdbId,
        input.title.trim(),
        input.originalTitle ?? null,
        input.year ?? null,
        input.poster ?? null,
        input.background ?? null,
        input.overview ?? null,
        input.runtimeMinutes ?? null,
        input.genres ? JSON.stringify(input.genres) : null,
        input.externalIds ? JSON.stringify(input.externalIds) : null,
        now,
        now,
      ],
    );
    await this.db.execute('UPDATE libraries SET updated_at = ? WHERE id = ?', [now, libraryId]);
    return this.getItem(profileId, id);
  }

  /** Soft delete: history and events are preserved. */
  async removeItem(profileId: string, itemId: string): Promise<void> {
    const row = await this.requireItemRow(profileId, itemId);
    if (row.removed_at) return;
    const now = nowIso();
    await this.db.execute('UPDATE library_items SET removed_at = ?, updated_at = ? WHERE id = ?', [now, now, itemId]);
  }

  async updateItem(
    profileId: string,
    itemId: string,
    patch: Partial<Pick<AddItemInput, 'title' | 'year' | 'poster' | 'background' | 'overview' | 'genres' | 'externalIds'>>,
  ): Promise<LibraryItem> {
    const row = await this.requireItemRow(profileId, itemId);
    const title = patch.title === undefined ? row.title : patch.title.trim().slice(0, 300);
    if (!title) throw badRequest('title must not be empty');

    await this.db.execute(
      `UPDATE library_items
          SET title = ?, year = ?, poster = ?, background = ?, overview = ?, genres = ?, external_ids = ?, updated_at = ?
        WHERE id = ?`,
      [
        title,
        patch.year === undefined ? row.year : patch.year,
        patch.poster === undefined ? row.poster : patch.poster,
        patch.background === undefined ? row.background : patch.background,
        patch.overview === undefined ? row.overview : patch.overview,
        patch.genres === undefined ? row.genres : JSON.stringify(patch.genres),
        patch.externalIds === undefined ? row.external_ids : JSON.stringify(patch.externalIds),
        nowIso(),
        itemId,
      ],
    );
    return this.getItem(profileId, itemId);
  }

  // ------------------------------------------------------------------ state

  async updateItemState(profileId: string, itemId: string, patch: ItemStatePatch): Promise<LibraryItem> {
    await this.requireItemRow(profileId, itemId);
    const existing = await this.db.queryOne<{
      hidden: number;
      no_notif: number;
      note: string | null;
      sort_position: number | null;
    }>('SELECT hidden, no_notif, note, sort_position FROM library_item_state WHERE item_id = ?', [itemId]);

    // Normalise stored 0/1 integers into booleans exactly once, here.
    const hidden = patch.hidden ?? (existing ? existing.hidden === 1 : false);
    const noNotif = patch.noNotif ?? (existing ? existing.no_notif === 1 : false);
    const note = patch.note === undefined ? (existing?.note ?? null) : patch.note;
    const sortPosition = patch.sortPosition === undefined ? (existing?.sort_position ?? null) : patch.sortPosition;

    if (note !== null && note.length > 2000) throw badRequest('note must be at most 2000 characters');

    await this.db.execute(
      `INSERT INTO library_item_state (item_id, hidden, no_notif, note, sort_position, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_id) DO UPDATE SET
         hidden = excluded.hidden,
         no_notif = excluded.no_notif,
         note = excluded.note,
         sort_position = excluded.sort_position,
         updated_at = excluded.updated_at`,
      [itemId, hidden ? 1 : 0, noNotif ? 1 : 0, note, sortPosition, nowIso()],
    );
    return this.getItem(profileId, itemId);
  }

  async setItemWatched(profileId: string, itemId: string, watched: boolean): Promise<LibraryItem> {
    const row = await this.requireItemRow(profileId, itemId);
    const target = mediaTarget({ mediaType: row.media_type, tmdbId: row.tmdb_id });
    await this.history.recordManualWatch(profileId, target, watched);
    return this.getItem(profileId, itemId);
  }

  /** Marks a season or episode watched for a series item. */
  async setSeriesProgressWatched(
    profileId: string,
    itemId: string,
    input: { season: number; episode?: number | null; watched: boolean },
  ): Promise<LibraryItem> {
    const row = await this.requireItemRow(profileId, itemId);
    if (row.media_type !== 'series') throw badRequest('Season/episode actions require a series item');
    const target: MediaTarget = mediaTarget({
      mediaType: 'series',
      tmdbId: row.tmdb_id,
      season: input.season,
      episode: input.episode ?? null,
    });
    await this.history.recordManualWatch(profileId, target, input.watched);
    return this.getItem(profileId, itemId);
  }

  async dismissItem(profileId: string, itemId: string, dismissed = true): Promise<LibraryItem> {
    const row = await this.requireItemRow(profileId, itemId);
    const target = mediaTarget({ mediaType: row.media_type, tmdbId: row.tmdb_id });
    await this.history.setDismissed(profileId, target, dismissed);
    return this.getItem(profileId, itemId);
  }

  async dismissMedia(profileId: string, target: MediaTarget, dismissed = true): Promise<void> {
    await this.history.setDismissed(profileId, target, dismissed);
  }

  // ---------------------------------------------------------------- helpers

  private async requireLibrary(profileId: string, libraryId: string): Promise<LibraryRow> {
    const row = await this.db.queryOne<LibraryRow>('SELECT * FROM libraries WHERE id = ? AND profile_id = ?', [
      libraryId,
      profileId,
    ]);
    if (!row) throw notFound('Library not found');
    return row;
  }

  private async requireItemRow(profileId: string, itemId: string): Promise<ItemRow> {
    const row = await this.db.queryOne<ItemRow>(
      `SELECT i.*, s.hidden, s.no_notif, s.note, s.sort_position
         FROM library_items i
         JOIN libraries l ON l.id = i.library_id
         LEFT JOIN library_item_state s ON s.item_id = i.id
        WHERE i.id = ? AND l.profile_id = ?`,
      [itemId, profileId],
    );
    if (!row) throw notFound('Library item not found');
    return row;
  }
}

/**
 * Item projection. Parameters, in order: profileId (series aggregate),
 * profileId (latest movie event), libraryId, [limit, offset].
 */
const ITEM_SELECT = `
SELECT i.*,
       s.hidden, s.no_notif, s.note, s.sort_position,
       lv.event_type AS latest_event_type,
       lv.position_seconds AS latest_position,
       lv.duration_seconds AS latest_duration,
       lv.occurred_at AS latest_occurred_at,
       sw.any_watched AS series_any_watched,
       ms.dismissed, ms.dismissed_at
  FROM library_items i
  JOIN libraries l ON l.id = i.library_id
  LEFT JOIN library_item_state s ON s.item_id = i.id
  LEFT JOIN latest_viewing_events lv
    ON lv.profile_id = ? AND lv.media_type = i.media_type AND lv.tmdb_id = i.tmdb_id
   AND lv.season IS NULL AND lv.episode IS NULL
  LEFT JOIN (
    SELECT media_type, tmdb_id,
           MAX(CASE WHEN event_type IN ('finish', 'watched') THEN 1 ELSE 0 END) AS any_watched
      FROM latest_viewing_events
     WHERE profile_id = ? AND media_type = 'series'
     GROUP BY media_type, tmdb_id
  ) sw ON sw.media_type = i.media_type AND sw.tmdb_id = i.tmdb_id
  LEFT JOIN media_state ms
    ON ms.profile_id = ? AND ms.media_type = i.media_type AND ms.tmdb_id = i.tmdb_id
`;

function rowToLibrarySummary(row: LibraryRow & { item_count?: number | null }): LibrarySummary {
  return {
    id: row.id,
    profileId: row.profile_id,
    name: row.name,
    kind: row.kind,
    isDefault: row.is_default === 1,
    itemCount: Number(row.item_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToLibraryItem(row: ItemRow): LibraryItem {
  const latestWatched = row.latest_event_type === 'finish' || row.latest_event_type === 'watched';
  const seriesWatched = row.series_any_watched === 1;
  const watched = latestWatched || seriesWatched;
  const progress =
    row.latest_position !== null && row.latest_duration !== null && row.latest_duration > 0
      ? Math.min(1, Math.max(0, row.latest_position / row.latest_duration))
      : null;

  const state: LibraryItemState = {
    watched,
    progress,
    playheadSeconds: row.latest_position,
    lastWatchedAt: row.latest_occurred_at,
    hidden: row.hidden === 1,
    noNotif: row.no_notif === 1,
    dismissed: row.dismissed === 1,
    dismissedAt: row.dismissed_at,
    note: row.note,
    sortPosition: row.sort_position,
  };

  return {
    id: row.id,
    libraryId: row.library_id,
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    title: row.title,
    originalTitle: row.original_title,
    year: row.year,
    poster: row.poster,
    background: row.background,
    overview: row.overview,
    runtimeMinutes: row.runtime_minutes,
    genres: parseJsonColumn<string[]>(row.genres) ?? [],
    externalIds: parseJsonColumn<Record<string, string>>(row.external_ids) ?? {},
    addedAt: row.added_at,
    updatedAt: row.updated_at,
    removedAt: row.removed_at,
    state,
  };
}

function validateItemInput(input: AddItemInput): MediaTarget {
  if (input.mediaType !== 'movie' && input.mediaType !== 'series') {
    throw badRequest('mediaType must be movie or series');
  }
  const tmdbId = String(input.tmdbId ?? '').trim();
  if (!/^[A-Za-z0-9:_-]{1,64}$/.test(tmdbId)) {
    throw badRequest('tmdbId must be 1-64 characters of letters, digits, :, _ or -');
  }
  if (!input.title || input.title.trim().length === 0) throw badRequest('title is required');
  if (input.title.length > 300) throw badRequest('title must be at most 300 characters');
  if (input.year !== undefined && input.year !== null && (!Number.isInteger(input.year) || input.year < 1800 || input.year > 3000)) {
    throw badRequest('year is out of range');
  }
  return mediaTarget({ mediaType: input.mediaType, tmdbId });
}
