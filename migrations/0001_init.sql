-- AtlasMedia server — initial schema (SQLite and Cloudflare D1 compatible).
--
-- Design notes:
--  * `viewing_events` is append-only and is the source of truth for watch
--    history. UPDATE and DELETE are blocked by triggers.
--  * Watch state ("watched", progress) is derived from the latest event per
--    media target, never stored as a mutable flag.
--  * Ratings, favorites, lists and dismissal flags are mutable metadata and
--    live in their own tables.
--  * `season`/`episode` are NULL for movies in the event log. In the mutable
--    tables they use -1 as an explicit "not applicable" sentinel so that
--    composite primary keys and ON CONFLICT upserts stay simple.

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- identities

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_members (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  google_sub TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  PRIMARY KEY (profile_id, google_sub)
);

CREATE INDEX IF NOT EXISTS idx_profile_members_sub ON profile_members(google_sub);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  google_sub TEXT NOT NULL,
  email TEXT,
  device_name TEXT,
  platform TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_profile ON sessions(profile_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT,
  replaced_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_session ON refresh_tokens(session_id);

CREATE TABLE IF NOT EXISTS revoked_access_tokens (
  jti TEXT PRIMARY KEY,
  session_id TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_invites (
  code TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_profile_invites_profile ON profile_invites(profile_id);

CREATE TABLE IF NOT EXISTS device_codes (
  device_code TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  device_name TEXT,
  platform TEXT,
  google_sub TEXT,
  email TEXT,
  profile_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_at TEXT,
  consumed_at TEXT,
  last_polled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_codes_user_code ON device_codes(user_code);

-- ------------------------------------------------------------------ libraries

CREATE TABLE IF NOT EXISTS libraries (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'mixed',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, name)
);

CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
  tmdb_id TEXT NOT NULL,
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  poster TEXT,
  background TEXT,
  overview TEXT,
  runtime_minutes REAL,
  genres TEXT,
  external_ids TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  UNIQUE (library_id, media_type, tmdb_id)
);

CREATE INDEX IF NOT EXISTS idx_library_items_library ON library_items(library_id, added_at DESC);

CREATE TABLE IF NOT EXISTS library_item_state (
  item_id TEXT PRIMARY KEY REFERENCES library_items(id) ON DELETE CASCADE,
  hidden INTEGER NOT NULL DEFAULT 0,
  no_notif INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  sort_position REAL,
  updated_at TEXT NOT NULL
);

-- Profile-wide per-title metadata: dismissal (used by continue watching) and
-- a place for future per-title flags.
CREATE TABLE IF NOT EXISTS media_state (
  profile_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  tmdb_id TEXT NOT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0,
  dismissed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, media_type, tmdb_id)
);

-- ----------------------------------------------------------- viewing history

CREATE TABLE IF NOT EXISTS viewing_sessions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  device_id TEXT,
  media_type TEXT NOT NULL,
  tmdb_id TEXT NOT NULL,
  season INTEGER,
  episode INTEGER,
  started_at TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  ended_at TEXT,
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL,
  finished INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'player'
);

CREATE INDEX IF NOT EXISTS idx_viewing_sessions_profile ON viewing_sessions(profile_id, last_event_at DESC);

CREATE TABLE IF NOT EXISTS viewing_events (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  session_id TEXT,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
  tmdb_id TEXT NOT NULL,
  season INTEGER,
  episode INTEGER,
  event_type TEXT NOT NULL,
  position_seconds REAL,
  duration_seconds REAL,
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'api',
  device_id TEXT,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_viewing_events_profile_time ON viewing_events(profile_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_viewing_events_target ON viewing_events(profile_id, media_type, tmdb_id, season, episode);
CREATE INDEX IF NOT EXISTS idx_viewing_events_session ON viewing_events(session_id);

-- Append-only enforcement. This is the core invariant of the history model.
CREATE TRIGGER IF NOT EXISTS viewing_events_no_update
BEFORE UPDATE ON viewing_events
BEGIN
  SELECT RAISE(ABORT, 'viewing_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS viewing_events_no_delete
BEFORE DELETE ON viewing_events
BEGIN
  SELECT RAISE(ABORT, 'viewing_events is append-only');
END;

-- Latest event per media target. Used to derive watched state, progress,
-- continue-watching and stats without mutable watch flags.
CREATE VIEW IF NOT EXISTS latest_viewing_events AS
SELECT
  id, profile_id, session_id, media_type, tmdb_id, season, episode,
  event_type, position_seconds, duration_seconds, occurred_at, recorded_at,
  source, device_id, payload
FROM (
  SELECT
    e.*,
    ROW_NUMBER() OVER (
      PARTITION BY e.profile_id, e.media_type, e.tmdb_id, COALESCE(e.season, -1), COALESCE(e.episode, -1)
      ORDER BY e.occurred_at DESC, e.recorded_at DESC, e.id DESC
    ) AS rn
  FROM viewing_events e
)
WHERE rn = 1;

-- ------------------------------------------------------- ratings / favorites

CREATE TABLE IF NOT EXISTS ratings (
  profile_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  tmdb_id TEXT NOT NULL,
  season INTEGER NOT NULL DEFAULT -1,
  episode INTEGER NOT NULL DEFAULT -1,
  rating REAL NOT NULL,
  rated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, media_type, tmdb_id, season, episode)
);

CREATE TABLE IF NOT EXISTS favorites (
  profile_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  tmdb_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, media_type, tmdb_id)
);

CREATE TABLE IF NOT EXISTS lists (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'custom',
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, name)
);

CREATE TABLE IF NOT EXISTS list_items (
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
  tmdb_id TEXT NOT NULL,
  season INTEGER NOT NULL DEFAULT -1,
  episode INTEGER NOT NULL DEFAULT -1,
  title TEXT,
  poster TEXT,
  note TEXT,
  position REAL NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL,
  PRIMARY KEY (list_id, media_type, tmdb_id, season, episode)
);

CREATE INDEX IF NOT EXISTS idx_list_items_position ON list_items(list_id, position, added_at);

-- -------------------------------------------------------------- support data

CREATE TABLE IF NOT EXISTS metadata_cache (
  cache_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_jobs (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  library_id TEXT,
  stats TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_profile ON import_jobs(profile_id, created_at DESC);
