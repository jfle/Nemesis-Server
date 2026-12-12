-- Per-session refresh-token lifetime in days. Device-paired sessions
-- (TVs/tablets) get a long lifetime so they do not need re-pairing monthly;
-- web/Google sessions keep the configured default (30 days via the column
-- default for rows created before this migration).

ALTER TABLE sessions ADD COLUMN refresh_ttl_days INTEGER NOT NULL DEFAULT 30;
