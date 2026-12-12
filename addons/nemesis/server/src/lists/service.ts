import type { Database } from '../db/types.js';
import { badRequest, conflict, notFound } from '../util/errors.js';
import { randomId } from '../util/ids.js';
import { nowIso } from '../util/time.js';
import type { MediaType } from '../types.js';

interface ListRow {
  id: string;
  profile_id: string;
  name: string;
  description: string | null;
  kind: string;
  is_system: number;
  created_at: string;
  updated_at: string;
  item_count?: number | null;
}

interface ListItemRow {
  list_id: string;
  media_type: MediaType;
  tmdb_id: string;
  season: number;
  episode: number;
  title: string | null;
  poster: string | null;
  note: string | null;
  position: number;
  added_at: string;
}

export interface ListSummary {
  id: string;
  name: string;
  description: string | null;
  kind: string;
  isSystem: boolean;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListItem {
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  title: string | null;
  poster: string | null;
  note: string | null;
  position: number;
  addedAt: string;
}

export interface ListDetail extends ListSummary {
  items: ListItem[];
}

const NOT_APPLICABLE = -1;

export class ListsService {
  constructor(private readonly db: Database) {}

  async listLists(profileId: string): Promise<ListSummary[]> {
    const rows = await this.db.query<ListRow>(
      `SELECT l.*, COUNT(i.media_type) AS item_count
         FROM lists l
         LEFT JOIN list_items i ON i.list_id = l.id
        WHERE l.profile_id = ?
        GROUP BY l.id
        ORDER BY l.is_system DESC, l.created_at`,
      [profileId],
    );
    return rows.map(rowToListSummary);
  }

  async createList(
    profileId: string,
    input: { name: string; description?: string | null; kind?: string },
  ): Promise<ListSummary> {
    const name = input.name.trim().slice(0, 120);
    if (!name) throw badRequest('name is required');
    const existing = await this.db.queryOne<{ id: string }>('SELECT id FROM lists WHERE profile_id = ? AND name = ?', [
      profileId,
      name,
    ]);
    if (existing) throw conflict('A list with that name already exists');

    const now = nowIso();
    const id = randomId('lst');
    const kind = input.kind === 'watchlist' ? 'watchlist' : 'custom';
    await this.db.execute(
      `INSERT INTO lists (id, profile_id, name, description, kind, is_system, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      [id, profileId, name, input.description ?? null, kind, now, now],
    );
    return this.getList(profileId, id, false);
  }

  async getList(profileId: string, listId: string, includeItems = true): Promise<ListDetail> {
    const row = await this.db.queryOne<ListRow>(
      `SELECT l.*, (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id) AS item_count
         FROM lists l
        WHERE l.id = ? AND l.profile_id = ?`,
      [listId, profileId],
    );
    if (!row) throw notFound('List not found');

    const items = includeItems
      ? await this.db.query<ListItemRow>(
          'SELECT * FROM list_items WHERE list_id = ? ORDER BY position, added_at',
          [listId],
        )
      : [];

    return { ...rowToListSummary(row), items: items.map(rowToListItem) };
  }

  async updateList(
    profileId: string,
    listId: string,
    patch: { name?: string; description?: string | null },
  ): Promise<ListSummary> {
    const current = await this.requireList(profileId, listId);
    const name = patch.name === undefined ? current.name : patch.name.trim().slice(0, 120);
    if (!name) throw badRequest('name must not be empty');
    const description = patch.description === undefined ? current.description : patch.description;

    await this.db.execute('UPDATE lists SET name = ?, description = ?, updated_at = ? WHERE id = ? AND profile_id = ?', [
      name,
      description,
      nowIso(),
      listId,
      profileId,
    ]);
    return this.getList(profileId, listId, false);
  }

  async deleteList(profileId: string, listId: string): Promise<void> {
    const list = await this.requireList(profileId, listId);
    if (list.is_system === 1) throw conflict('System lists cannot be deleted');
    await this.db.execute('DELETE FROM lists WHERE id = ? AND profile_id = ?', [listId, profileId]);
  }

  async addItem(
    profileId: string,
    listId: string,
    input: {
      mediaType: MediaType;
      tmdbId: string;
      season?: number | null;
      episode?: number | null;
      title?: string | null;
      poster?: string | null;
      note?: string | null;
    },
  ): Promise<ListItem> {
    await this.requireList(profileId, listId);
    const mediaType = validateMediaType(input.mediaType);
    const tmdbId = validateId(input.tmdbId);
    const season = input.season ?? null;
    const episode = input.episode ?? null;
    if (mediaType === 'movie' && (season !== null || episode !== null)) {
      throw badRequest('Movies cannot have season or episode numbers');
    }
    if (episode !== null && season === null) throw badRequest('An episode requires a season');

    const existing = await this.db.queryOne<{ tmdb_id: string }>(
      'SELECT tmdb_id FROM list_items WHERE list_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
      [listId, mediaType, tmdbId, season ?? NOT_APPLICABLE, episode ?? NOT_APPLICABLE],
    );
    if (existing) throw conflict('That title is already in this list');

    const maxRow = await this.db.queryOne<{ max_position: number | null }>(
      'SELECT MAX(position) AS max_position FROM list_items WHERE list_id = ?',
      [listId],
    );
    const position = Number(maxRow?.max_position ?? -1) + 1;
    const now = nowIso();

    await this.db.execute(
      `INSERT INTO list_items (list_id, media_type, tmdb_id, season, episode, title, poster, note, position, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        listId,
        mediaType,
        tmdbId,
        season ?? NOT_APPLICABLE,
        episode ?? NOT_APPLICABLE,
        input.title ?? null,
        input.poster ?? null,
        input.note ?? null,
        position,
        now,
      ],
    );
    await this.db.execute('UPDATE lists SET updated_at = ? WHERE id = ?', [now, listId]);
    return {
      mediaType,
      tmdbId,
      season,
      episode,
      title: input.title ?? null,
      poster: input.poster ?? null,
      note: input.note ?? null,
      position,
      addedAt: now,
    };
  }

  async removeItem(
    profileId: string,
    listId: string,
    target: { mediaType: MediaType; tmdbId: string; season?: number | null; episode?: number | null },
  ): Promise<boolean> {
    await this.requireList(profileId, listId);
    const changed = await this.db.execute(
      'DELETE FROM list_items WHERE list_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
      [listId, target.mediaType, target.tmdbId, target.season ?? NOT_APPLICABLE, target.episode ?? NOT_APPLICABLE],
    );
    if (changed > 0) await this.db.execute('UPDATE lists SET updated_at = ? WHERE id = ?', [nowIso(), listId]);
    return changed > 0;
  }

  async updateItemNote(
    profileId: string,
    listId: string,
    target: { mediaType: MediaType; tmdbId: string; season?: number | null; episode?: number | null },
    note: string | null,
  ): Promise<void> {
    await this.requireList(profileId, listId);
    if (note !== null && note.length > 2000) throw badRequest('note must be at most 2000 characters');
    await this.db.execute(
      'UPDATE list_items SET note = ? WHERE list_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
      [note, listId, target.mediaType, target.tmdbId, target.season ?? NOT_APPLICABLE, target.episode ?? NOT_APPLICABLE],
    );
  }

  /** Moves an item to a new zero-based index and renumbers the list. */
  async moveItem(
    profileId: string,
    listId: string,
    target: { mediaType: MediaType; tmdbId: string; season?: number | null; episode?: number | null },
    newIndex: number,
  ): Promise<ListItem[]> {
    await this.requireList(profileId, listId);
    const rows = await this.db.query<ListItemRow>('SELECT * FROM list_items WHERE list_id = ? ORDER BY position, added_at', [
      listId,
    ]);
    const currentIndex = rows.findIndex(
      (row) =>
        row.media_type === target.mediaType &&
        row.tmdb_id === target.tmdbId &&
        row.season === (target.season ?? NOT_APPLICABLE) &&
        row.episode === (target.episode ?? NOT_APPLICABLE),
    );
    if (currentIndex === -1) throw notFound('List item not found');

    const clamped = Math.max(0, Math.min(rows.length - 1, Math.trunc(newIndex)));
    const [moved] = rows.splice(currentIndex, 1);
    if (!moved) throw notFound('List item not found');
    rows.splice(clamped, 0, moved);

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (!row) continue;
      await this.db.execute(
        'UPDATE list_items SET position = ? WHERE list_id = ? AND media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?',
        [index, listId, row.media_type, row.tmdb_id, row.season, row.episode],
      );
    }
    await this.db.execute('UPDATE lists SET updated_at = ? WHERE id = ?', [nowIso(), listId]);
    const detail = await this.getList(profileId, listId, true);
    return detail.items;
  }

  private async requireList(profileId: string, listId: string): Promise<ListRow> {
    const row = await this.db.queryOne<ListRow>('SELECT * FROM lists WHERE id = ? AND profile_id = ?', [listId, profileId]);
    if (!row) throw notFound('List not found');
    return row;
  }
}

function rowToListSummary(row: ListRow): ListSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    isSystem: row.is_system === 1,
    itemCount: Number(row.item_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToListItem(row: ListItemRow): ListItem {
  return {
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    season: row.season === NOT_APPLICABLE ? null : row.season,
    episode: row.episode === NOT_APPLICABLE ? null : row.episode,
    title: row.title,
    poster: row.poster,
    note: row.note,
    position: row.position,
    addedAt: row.added_at,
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
