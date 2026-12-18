-- Seal each issued refresh token on its row so a retried refresh request can
-- recover the same successor token while that successor is still unused.
-- Rotation stays single-use: once the successor has been used, replaying an
-- older token revokes the whole session family.

ALTER TABLE refresh_tokens ADD COLUMN token_sealed TEXT;
