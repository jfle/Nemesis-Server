-- Stable per-installation server identity (survives restarts/reinstalls of
-- the binary as long as the database lives). Clients key stored tokens by
-- this id so the same server reached via LAN and via Nabu Casa HTTPS is
-- recognised as one instance.

CREATE TABLE IF NOT EXISTS server_info (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
