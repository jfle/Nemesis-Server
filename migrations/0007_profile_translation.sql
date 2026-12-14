-- Move translation credentials out of the profile settings exposed to clients.
CREATE TABLE IF NOT EXISTS profile_translation (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  providers TEXT NOT NULL
);

INSERT OR IGNORE INTO profile_translation (profile_id, providers)
SELECT profile_id, json_extract(settings, '$.ai')
FROM profile_settings
WHERE CASE WHEN json_valid(settings) THEN json_type(settings, '$.ai') = 'array' ELSE FALSE END;

UPDATE profile_settings
SET settings = json_remove(settings, '$.ai')
WHERE CASE WHEN json_valid(settings) THEN json_type(settings, '$.ai') IS NOT NULL ELSE FALSE END;
