-- 0009_master_profile
--
-- One profile is the master: TVs and tablets are linked to it by default,
-- while every Home Assistant user keeps a profile of their own.
ALTER TABLE profiles ADD COLUMN is_master INTEGER NOT NULL DEFAULT 0;

-- Existing servers: the profile whose paired players were used last, or else
-- the oldest profile.
UPDATE profiles SET is_master = 1 WHERE id = (
  SELECT p.id FROM profiles p
   ORDER BY (SELECT MAX(s.last_seen_at) FROM sessions s
              WHERE s.profile_id = p.id AND s.platform IN ('android', 'androidtv') AND s.revoked_at IS NULL) DESC,
            p.created_at
   LIMIT 1
);
CREATE UNIQUE INDEX idx_profiles_master ON profiles(is_master) WHERE is_master = 1;

-- The first Home Assistant user to sign in claimed the local account's
-- profile, whoever that was. Where another Home Assistant owner has used the
-- master profile since, the claimer leaves it and gets an own profile at the
-- next sign-in. Members who joined later, by invite, are not touched.
DELETE FROM profile_members WHERE rowid IN (
  SELECT h.rowid
    FROM profile_members h
    JOIN profiles p ON p.id = h.profile_id AND p.is_master = 1
   WHERE h.subject LIKE 'ha:%'
     AND EXISTS (SELECT 1 FROM profile_members l
                  WHERE l.profile_id = h.profile_id AND l.subject = 'local-user' AND l.created_at < h.created_at)
     AND NOT EXISTS (SELECT 1 FROM profile_members e
                      WHERE e.profile_id = h.profile_id AND e.subject LIKE 'ha:%' AND e.created_at < h.created_at)
     AND EXISTS (SELECT 1 FROM profile_members o
                  WHERE o.profile_id = h.profile_id AND o.subject LIKE 'ha:%' AND o.role = 'owner'
                    AND o.subject <> h.subject AND o.last_used_at > COALESCE(h.last_used_at, h.created_at))
);
UPDATE sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), revoked_reason = 'member_removed'
 WHERE revoked_at IS NULL AND subject LIKE 'ha:%'
   AND NOT EXISTS (SELECT 1 FROM profile_members m WHERE m.profile_id = sessions.profile_id AND m.subject = sessions.subject);
