-- New-episode notifications generated from TMDB episode release dates.

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  series_tmdb_id TEXT NOT NULL,
  season INTEGER NOT NULL,
  episode INTEGER NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE (profile_id, series_tmdb_id, season, episode)
);

CREATE INDEX IF NOT EXISTS idx_notifications_profile_created
  ON notifications (profile_id, created_at DESC);
