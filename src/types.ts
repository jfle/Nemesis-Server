export const MEDIA_TYPES = ['movie', 'series'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const VIEWING_EVENT_TYPES = [
  'start',
  'progress',
  'pause',
  'resume',
  'stop',
  'finish',
  'watched',
  'unwatched',
] as const;
export type ViewingEventType = (typeof VIEWING_EVENT_TYPES)[number];

export const VIEWING_EVENT_SOURCES = ['player', 'manual', 'import', 'api'] as const;
export type ViewingEventSource = (typeof VIEWING_EVENT_SOURCES)[number];

export const PROFILE_ROLES = ['owner', 'member'] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];

export interface Profile {
  id: string;
  name: string;
  avatar: string | null;
  isDefault: boolean;
  /** TVs and tablets are linked to this profile by default. At most one per server. */
  isMaster: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SessionInfo {
  id: string;
  deviceName: string | null;
  platform: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  current: boolean;
}

export interface AuthContext {
  profileId: string;
  subject: string;
  email: string | null;
  sessionId: string;
  jti: string;
  role: ProfileRole;
  expiresAt: string;
}

/** A concrete playable target: a movie, or one episode of a series. */
export interface MediaTarget {
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
}

export function mediaTarget(input: {
  mediaType: MediaType;
  tmdbId: string;
  season?: number | null;
  episode?: number | null;
}): MediaTarget {
  const season = input.season ?? null;
  const episode = input.episode ?? null;
  if (input.mediaType === 'movie' && (season !== null || episode !== null)) {
    return { mediaType: 'movie', tmdbId: input.tmdbId, season: null, episode: null };
  }
  if (input.mediaType === 'series' && (season === null) !== (episode === null)) {
    // Season-only targets are allowed (season = n, episode = null).
    return { mediaType: 'series', tmdbId: input.tmdbId, season, episode };
  }
  return { mediaType: input.mediaType, tmdbId: input.tmdbId, season, episode };
}

export function mediaTargetKey(target: MediaTarget): string {
  return `${target.mediaType}:${target.tmdbId}:${target.season ?? '-'}:${target.episode ?? '-'}`;
}

export interface NewViewingEvent {
  mediaType: MediaType;
  tmdbId: string;
  season?: number | null;
  episode?: number | null;
  eventType: ViewingEventType;
  positionSeconds?: number | null;
  durationSeconds?: number | null;
  occurredAt?: string;
  source?: ViewingEventSource;
  deviceId?: string | null;
  sessionId?: string | null;
  payload?: unknown;
  /** Deterministic id, used to make imports idempotent. */
  id?: string;
}

export interface ViewingEvent {
  id: string;
  profileId: string;
  sessionId: string | null;
  mediaType: MediaType;
  tmdbId: string;
  season: number | null;
  episode: number | null;
  eventType: ViewingEventType;
  positionSeconds: number | null;
  durationSeconds: number | null;
  occurredAt: string;
  recordedAt: string;
  source: ViewingEventSource;
  deviceId: string | null;
  payload: unknown;
}

export interface LibrarySummary {
  id: string;
  profileId: string;
  name: string;
  kind: 'mixed' | 'movie' | 'series';
  isDefault: boolean;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryItem {
  id: string;
  libraryId: string;
  mediaType: MediaType;
  tmdbId: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  poster: string | null;
  background: string | null;
  overview: string | null;
  runtimeMinutes: number | null;
  genres: string[];
  externalIds: Record<string, string>;
  addedAt: string;
  updatedAt: string;
  removedAt: string | null;
  state: LibraryItemState;
}

export interface LibraryItemState {
  completed?: boolean;
  /** Derived from viewing_events (latest event per target). */
  watched: boolean;
  /** Progress of the latest event: 0…1, or null when no duration is known. */
  progress: number | null;
  playheadSeconds: number | null;
  lastWatchedAt: string | null;
  hidden: boolean;
  noNotif: boolean;
  dismissed: boolean;
  dismissedAt: string | null;
  note: string | null;
  sortPosition: number | null;
}
