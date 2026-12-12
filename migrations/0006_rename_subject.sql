-- 0006_rename_subject
--
-- Accounts are no longer identified by a Google subject: sign-in is Home
-- Assistant ingress (`ha:<user-id>`), the local dev login (`dev:<name>`) or a
-- paired device. The stored values were already generic, so the columns are
-- renamed without touching data.
ALTER TABLE profile_members RENAME COLUMN google_sub TO subject;
ALTER TABLE sessions RENAME COLUMN google_sub TO subject;
ALTER TABLE device_codes RENAME COLUMN google_sub TO subject;
