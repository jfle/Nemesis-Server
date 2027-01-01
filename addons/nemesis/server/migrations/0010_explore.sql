-- Explore (search 2.0): what a profile thinks of suggested titles, and its saved filter rows.
CREATE TABLE IF NOT EXISTS explore_feedback (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL,
  tmdb_id TEXT NOT NULL,
  value TEXT NOT NULL CHECK (value IN ('like', 'dislike', 'seen')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, media_type, tmdb_id)
);

CREATE TABLE IF NOT EXISTS explore_shelves (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  shelves TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
