import type { ServerConfig } from '../config.js';
import type { Database } from '../db/types.js';
import { badRequest, conflict, forbidden, gone, notFound, unauthorized } from '../util/errors.js';
import { bytesToBase64Url } from '../util/base64.js';
import { generateUserCode, normalizeUserCode, randomId, randomToken, sha256Hex } from '../util/ids.js';
import { decodeJwt, signHs256, verifyHs256 } from '../util/jwt.js';
import { SecretBox } from '../util/secretbox.js';
import { addDays, addSeconds, isPast, nowIso } from '../util/time.js';
import type { AuthContext, Profile, ProfileRole, SessionInfo } from '../types.js';

/** The development account every profile belonged to before Home Assistant sign-in. */
const LEGACY_LOCAL_SUBJECT = 'local-user';

/**
 * Account of players linked to the master profile by someone who does not
 * belong to it. It is a plain member, so approving a player never hands out
 * owner rights over the master profile.
 */
export const SHARED_PLAYERS_SUBJECT = 'players';

/** Platforms that are linked to the master profile by default. */
const PLAYER_PLATFORMS = new Set(['android', 'androidtv']);

interface ProfileRow {
  id: string;
  name: string;
  avatar: string | null;
  is_default: number;
  is_master: number;
  created_at: string;
  updated_at: string;
}

interface MembershipRow {
  profile_id: string;
  subject: string;
  email: string | null;
  role: string;
  created_at: string;
  last_used_at: string | null;
}

/** Refresh lifetime for device-paired (TV/tablet) sessions, in days. */
export const DEVICE_SESSION_REFRESH_TTL_DAYS = 180;

interface SessionRow {
  id: string;
  profile_id: string;
  subject: string;
  email: string | null;
  device_name: string | null;
  platform: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
  refresh_ttl_days: number;
}

interface RefreshTokenRow {
  id: string;
  session_id: string;
  token_hash: string;
  issued_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  replaced_by: string | null;
  token_sealed: string | null;
}

interface DeviceCodeRow {
  device_code: string;
  user_code: string;
  device_name: string | null;
  platform: string | null;
  subject: string | null;
  email: string | null;
  profile_id: string | null;
  status: string;
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  consumed_at: string | null;
  last_polled_at: string | null;
}

interface InviteRow {
  code: string;
  profile_id: string;
  role: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  max_uses: number | null;
  uses: number;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshExpiresIn: number;
  sessionId: string;
  profile: Profile;
  session: SessionInfo;
}

export interface LoginResult extends AuthTokens {
  /** Every profile this account can access, newest activity first. */
  profiles: Profile[];
}

export interface DeviceCodeStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  interval: number;
  expiresIn: number;
  expiresAt: string;
}

export interface AuthServiceOptions {
  now?: () => Date;
}

/**
 * Owns identity: subject sign-in (HA ingress / dev), profile membership, sessions, refresh-token
 * rotation with reuse detection, access-token revocation and device pairing.
 *
 * Tokens are never stored in plaintext. Refresh tokens are opaque and hashed;
 * access tokens are short-lived HS256 JWTs whose `jti` can be revoked.
 */
export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly config: ServerConfig,
    private readonly options: AuthServiceOptions = {},
  ) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private nowString(): string {
    return nowIso(this.now());
  }

  private refreshBoxPromise: Promise<SecretBox> | null = null;

  /** Seals refresh tokens at rest with a key derived from the server's token secret. */
  private refreshBox(): Promise<SecretBox> {
    if (!this.refreshBoxPromise) {
      this.refreshBoxPromise = (async () => {
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(`atlasmedia-refresh-token:${this.config.tokenSecret}`),
        );
        return SecretBox.create(bytesToBase64Url(new Uint8Array(digest)));
      })();
    }
    return this.refreshBoxPromise;
  }

  private async sealRefreshToken(token: string, tokenId: string): Promise<string> {
    return (await this.refreshBox()).seal(token, `refresh-token:${tokenId}`);
  }

  private async openRefreshToken(sealed: string, tokenId: string): Promise<string> {
    return (await this.refreshBox()).open(sealed, `refresh-token:${tokenId}`);
  }

  // ------------------------------------------------------------------ login

  /**
   * Creates a session for an arbitrary account without contacting an identity provider.
   *
   * This is the single implementation behind both the `dev-token` CLI and the
   * console's development login. It performs no security checks of its own:
   * callers must gate it behind `config.allowInsecureConfig` (the HTTP route
   * does) or filesystem access to the database (the CLI does).
   */
  async loginAsDev(input: {
    sub: string;
    email?: string | null;
    name?: string | null;
    profileId?: string | null;
    deviceName?: string | null;
    platform?: string | null;
  }): Promise<LoginResult> {
    const subject = input.sub.trim();
    if (!subject) throw badRequest('sub is required');
    const email = input.email?.trim() || null;

    const memberships = await this.db.query<ProfileRow & MembershipRow>(
      `SELECT p.*, m.role, m.last_used_at
         FROM profile_members m
         JOIN profiles p ON p.id = m.profile_id
        WHERE m.subject = ?
        ORDER BY COALESCE(m.last_used_at, m.created_at) DESC`,
      [subject],
    );

    let profile: ProfileRow;
    if (memberships.length === 0) {
      if (input.profileId) throw notFound('No profiles are linked to this account yet');
      profile = await this.createProfile({
        name: input.name?.trim() || deriveProfileName(null, email),
        subject,
        email,
        makeDefault: true,
      });
    } else {
      const selected = input.profileId
        ? memberships.find((row) => row.id === input.profileId)
        : memberships[0];
      if (!selected) throw forbidden('This account cannot access that profile');
      profile = selected;
    }

    const session = await this.createSession({
      profileId: profile.id,
      subject,
      email,
      deviceName: input.deviceName ?? 'dev-console',
      platform: input.platform ?? 'web',
    });
    await this.touchMembership(profile.id, subject);

    const tokens = await this.issueTokens(session, profile);
    return { ...tokens, profiles: await this.listProfiles(subject) };
  }

  /**
   * Session for a Home Assistant user authenticated by Supervisor ingress
   * (see http/ingress.ts for how the identity is trusted). The HA user id
   * is namespaced as the account subject (`ha:<id>`), so Home Assistant
   * users and local dev accounts live side by side without colliding. First
   * ingress sign-in provisions the account and its default profile.
   *
   * Profiles made before Home Assistant sign-in existed belong to the local
   * development account (`local-user`), which is where a Stremio import run
   * from the console lands. The first Home Assistant user to sign in claims
   * those profiles, so their library is not left behind in an account nobody
   * can reach any more. A claimed profile is selected for this sign-in.
   */
  async loginWithHomeAssistant(input: {
    haUserId: string;
    username?: string | null;
    displayName?: string | null;
  }): Promise<LoginResult> {
    const haUserId = input.haUserId.trim();
    if (!haUserId) throw badRequest('Home Assistant user id is required');
    await this.claimLegacyProfiles(`ha:${haUserId}`);
    return this.loginAsDev({
      sub: `ha:${haUserId}`,
      email: null,
      name: input.displayName?.trim() || input.username || null,
      deviceName: 'Home Assistant ingress',
      platform: 'ingress',
    });
  }

  /**
   * Adds [subject] as an owner of every profile owned by the legacy
   * `local-user` account that no Home Assistant user belongs to yet, and
   * marks it as that subject's most recently used profile. Nothing is moved
   * or deleted: the local account keeps its membership.
   */
  private async claimLegacyProfiles(subject: string): Promise<void> {
    const rows = await this.db.query<{ profile_id: string }>(
      `SELECT m.profile_id
         FROM profile_members m
        WHERE m.subject = ? AND m.role = 'owner'
          AND NOT EXISTS (
            SELECT 1 FROM profile_members h WHERE h.profile_id = m.profile_id AND h.subject LIKE 'ha:%'
          )`,
      [LEGACY_LOCAL_SUBJECT],
    );
    if (rows.length === 0) return;
    const now = this.nowString();
    for (const row of rows) {
      await this.db.execute(
        `INSERT INTO profile_members (profile_id, subject, email, role, created_at, last_used_at)
         VALUES (?, ?, NULL, 'owner', ?, ?)`,
        [row.profile_id, subject, now, now],
      );
    }
  }


  // --------------------------------------------------------------- profiles

  async listProfiles(subject: string): Promise<Profile[]> {
    const rows = await this.db.query<ProfileRow>(
      `SELECT p.*
         FROM profile_members m
         JOIN profiles p ON p.id = m.profile_id
        WHERE m.subject = ?
        ORDER BY COALESCE(m.last_used_at, m.created_at) DESC`,
      [subject],
    );
    return rows.map(toProfile);
  }

  async getProfile(profileId: string): Promise<Profile> {
    const row = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [profileId]);
    if (!row) throw notFound('Profile not found');
    return toProfile(row);
  }

  async createProfile(input: {
    name: string;
    subject: string;
    email?: string | null;
    avatar?: string | null;
    makeDefault?: boolean;
  }): Promise<ProfileRow> {
    const name = input.name.trim().slice(0, 80) || 'My Profile';
    const now = this.nowString();
    const id = randomId('prf');
    const isDefault = input.makeDefault ? 1 : 0;

    await this.db.execute(
      // The first profile on a server is the master.
      `INSERT INTO profiles (id, name, avatar, is_default, is_master, created_at, updated_at)
       VALUES (?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM profiles), ?, ?)`,
      [id, name, input.avatar ?? null, isDefault, now, now],
    );
    await this.db.execute(
      `INSERT INTO profile_members (profile_id, subject, email, role, created_at, last_used_at)
       VALUES (?, ?, ?, 'owner', ?, ?)`,
      [id, input.subject, input.email ?? null, now, now],
    );

    // A brand new profile gets one library and one system list so the client
    // always has somewhere to write.
    const libraryId = randomId('lib');
    await this.db.execute(
      `INSERT INTO libraries (id, profile_id, name, kind, is_default, created_at, updated_at)
       VALUES (?, ?, 'My Library', 'mixed', 1, ?, ?)`,
      [libraryId, id, now, now],
    );
    await this.db.execute(
      `INSERT INTO lists (id, profile_id, name, description, kind, is_system, created_at, updated_at)
       VALUES (?, ?, 'Watchlist', 'Titles saved for later', 'watchlist', 1, ?, ?)`,
      [randomId('lst'), id, now, now],
    );

    const created = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [id]);
    if (!created) throw notFound('Profile could not be created');
    return created;
  }

  async updateProfile(profileId: string, patch: { name?: string; avatar?: string | null }): Promise<Profile> {
    const current = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [profileId]);
    if (!current) throw notFound('Profile not found');

    const name = patch.name === undefined ? current.name : patch.name.trim().slice(0, 80);
    if (patch.name !== undefined && name.length === 0) throw badRequest('name must not be empty');
    const avatar = patch.avatar === undefined ? current.avatar : patch.avatar;

    await this.db.execute('UPDATE profiles SET name = ?, avatar = ?, updated_at = ? WHERE id = ?', [
      name,
      avatar,
      this.nowString(),
      profileId,
    ]);
    const updated = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [profileId]);
    if (!updated) throw notFound('Profile not found');
    return toProfile(updated);
  }

  async listMembers(profileId: string): Promise<
    Array<{ subject: string; email: string | null; role: ProfileRole; createdAt: string; lastUsedAt: string | null }>
  > {
    const rows = await this.db.query<MembershipRow>(
      'SELECT * FROM profile_members WHERE profile_id = ? ORDER BY created_at',
      [profileId],
    );
    return rows.map((row) => ({
      subject: row.subject,
      email: row.email,
      role: row.role === 'owner' ? 'owner' : 'member',
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }));
  }

  // ---------------------------------------------------------------- invites

  async createInvite(
    profileId: string,
    createdBy: string,
    options: { role?: ProfileRole; expiresInDays?: number; maxUses?: number } = {},
  ): Promise<{ code: string; role: ProfileRole; expiresAt: string | null; maxUses: number | null }> {
    const role: ProfileRole = options.role === 'owner' ? 'owner' : 'member';
    const now = this.now();
    const expiresAt = options.expiresInDays ? addDays(nowIso(now), options.expiresInDays) : null;
    const maxUses = options.maxUses ?? null;
    const code = `nmi_${randomToken(18)}`;

    await this.db.execute(
      `INSERT INTO profile_invites (code, profile_id, role, created_by, created_at, expires_at, max_uses, uses)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      [code, profileId, role, createdBy, nowIso(now), expiresAt, maxUses],
    );
    return { code, role, expiresAt, maxUses };
  }

  async acceptInvite(code: string, subject: string, email: string | null): Promise<Profile> {
    const invite = await this.db.queryOne<InviteRow>('SELECT * FROM profile_invites WHERE code = ?', [code]);
    if (!invite) throw notFound('Invite not found');
    if (invite.expires_at && isPast(invite.expires_at, this.nowString())) throw gone('Invite has expired');
    if (invite.max_uses !== null && invite.uses >= invite.max_uses) throw gone('Invite has already been used');

    const existing = await this.db.queryOne<MembershipRow>(
      'SELECT * FROM profile_members WHERE profile_id = ? AND subject = ?',
      [invite.profile_id, subject],
    );
    if (existing) throw conflict('This account is already a member of that profile');

    const now = this.nowString();
    await this.db.execute(
      `INSERT INTO profile_members (profile_id, subject, email, role, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [invite.profile_id, subject, email, invite.role, now, now],
    );
    await this.db.execute('UPDATE profile_invites SET uses = uses + 1 WHERE code = ?', [code]);

    const profile = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [invite.profile_id]);
    if (!profile) throw notFound('Profile not found');
    return toProfile(profile);
  }

  async removeMember(profileId: string, subject: string): Promise<void> {
    const members = await this.db.query<MembershipRow>('SELECT * FROM profile_members WHERE profile_id = ?', [profileId]);
    const target = members.find((member) => member.subject === subject);
    if (!target) throw notFound('Member not found');
    const owners = members.filter((member) => member.role === 'owner');
    if (target.role === 'owner' && owners.length <= 1) {
      throw conflict('A profile must keep at least one owner');
    }
    await this.db.execute('DELETE FROM profile_members WHERE profile_id = ? AND subject = ?', [profileId, subject]);
    await this.db.execute(
      `UPDATE sessions SET revoked_at = ?, revoked_reason = 'member_removed'
        WHERE profile_id = ? AND subject = ? AND revoked_at IS NULL`,
      [this.nowString(), profileId, subject],
    );
  }

  /**
   * Deletes a profile the caller owns (and, via cascade, its libraries,
   * history, ratings, lists, settings and notifications). Refuses to delete
   * the account's only accessible profile, so a signed-in account is never
   * left profile-less by this endpoint (account deletion is the path for
   * removing everything). Sessions on the profile are revoked first.
   */
  async deleteProfile(auth: AuthContext, profileId: string): Promise<void> {
    await this.assertOwner(profileId, auth.subject);
    const accessible = await this.listProfiles(auth.subject);
    if (accessible.length <= 1) throw badRequest('Cannot delete your only profile');
    await this.db.execute(
      `UPDATE sessions SET revoked_at = ?, revoked_reason = 'profile_deleted'
       WHERE profile_id = ? AND revoked_at IS NULL`,
      [this.nowString(), profileId],
    );
    await this.db.execute('DELETE FROM profiles WHERE id = ?', [profileId]);
  }

  /**
   * Deletes the caller's account footprint: every profile they own (with
   * cascade), their memberships in profiles owned by others, and all of
   * their sessions/device codes. Other members' profiles are unaffected
   * apart from losing this membership.
   */
  async deleteAccount(auth: AuthContext): Promise<void> {
    const owned = await this.db.query<{ profile_id: string }>(
      'SELECT profile_id FROM profile_members WHERE subject = ? AND role = ?',
      [auth.subject, 'owner'],
    );
    for (const row of owned) {
      await this.db.execute(
        `UPDATE sessions SET revoked_at = ?, revoked_reason = 'account_deleted'
         WHERE profile_id = ? AND revoked_at IS NULL`,
        [this.nowString(), row.profile_id],
      );
      await this.db.execute('DELETE FROM profiles WHERE id = ?', [row.profile_id]);
    }
    await this.db.execute('DELETE FROM profile_members WHERE subject = ?', [auth.subject]);
    await this.db.execute('DELETE FROM sessions WHERE subject = ?', [auth.subject]);
    await this.db.execute('DELETE FROM device_codes WHERE subject = ?', [auth.subject]);
  }

  // --------------------------------------------------------------- sessions

  private async createSession(input: {
    profileId: string;
    subject: string;
    email: string | null;
    deviceName: string | null;
    platform: string | null;
    /** Per-session-class refresh lifetime; defaults to the configured TTL. */
    refreshTtlDays?: number;
  }): Promise<SessionRow> {
    const now = this.now();
    const id = randomId('ses');
    const refreshTtlDays = input.refreshTtlDays ?? this.config.refreshTokenTtlDays;
    const expiresAt = addDays(nowIso(now), refreshTtlDays);
    await this.db.execute(
      `INSERT INTO sessions
         (id, profile_id, subject, email, device_name, platform, created_at, last_seen_at, expires_at, refresh_ttl_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.profileId,
        input.subject,
        input.email,
        input.deviceName,
        input.platform,
        nowIso(now),
        nowIso(now),
        expiresAt,
        refreshTtlDays,
      ],
    );
    const row = await this.db.queryOne<SessionRow>('SELECT * FROM sessions WHERE id = ?', [id]);
    if (!row) throw notFound('Session could not be created');
    return row;
  }

  private async createAccessToken(session: SessionRow, profileId: string): Promise<string> {
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    const expiresAt = issuedAt + this.config.accessTokenTtlSeconds;
    return signHs256(
      {
        iss: 'nemesis',
        typ: 'access',
        sub: session.subject,
        pid: profileId,
        sid: session.id,
        jti: randomId('at'),
        email: session.email,
        iat: issuedAt,
        exp: expiresAt,
      },
      this.config.tokenSecret,
    );
  }

  private async issueTokens(session: SessionRow, profile: ProfileRow): Promise<AuthTokens> {
    const now = this.now();
    const accessToken = await this.createAccessToken(session, profile.id);
    const refreshToken = `rt_${randomToken(32)}`;
    const refreshHash = await sha256Hex(refreshToken);
    const refreshId = randomId('rft');
    const ttlDays = session.refresh_ttl_days || this.config.refreshTokenTtlDays;
    const refreshExpiresAt = addSeconds(nowIso(now), ttlDays * 24 * 60 * 60);
    const sealed = await this.sealRefreshToken(refreshToken, refreshId);
    await this.db.execute(
      `INSERT INTO refresh_tokens (id, session_id, token_hash, issued_at, expires_at, token_sealed)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [refreshId, session.id, refreshHash, nowIso(now), refreshExpiresAt, sealed],
    );

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.config.accessTokenTtlSeconds,
      refreshExpiresIn: ttlDays * 24 * 60 * 60,
      sessionId: session.id,
      profile: toProfile(profile),
      session: toSessionInfo(session, true),
    };
  }

  /**
   * Rotates a refresh token. A retried request that still presents the
   * previous token while its successor is unused gets that same successor
   * back (idempotent rotation), so a dropped response or network retry does
   * not destroy the device session. Presenting an older token after its
   * successor has already been used is treated as theft: the whole session
   * family is revoked.
   */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const token = refreshToken.trim();
    if (!token) throw badRequest('refreshToken is required');
    const hash = await sha256Hex(token);

    // A concurrent duplicate may advance the row between our read and
    // conditional update; re-read and handle it as an idempotent replay.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const row = await this.db.queryOne<RefreshTokenRow>('SELECT * FROM refresh_tokens WHERE token_hash = ?', [hash]);
      if (!row) throw unauthorized('Invalid refresh token', { code: 'invalid_grant' });
      if (row.revoked_at) throw unauthorized('Refresh token revoked', { code: 'invalid_grant' });
      if (isPast(row.expires_at, this.nowString())) throw unauthorized('Refresh token expired', { code: 'invalid_grant' });

      const session = await this.db.queryOne<SessionRow>('SELECT * FROM sessions WHERE id = ?', [row.session_id]);
      if (!session) throw unauthorized('Session no longer exists', { code: 'invalid_grant' });
      if (session.revoked_at) throw unauthorized('Session revoked', { code: 'invalid_grant' });
      if (isPast(session.expires_at, this.nowString())) throw unauthorized('Session expired', { code: 'invalid_grant' });

      const profile = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [session.profile_id]);
      if (!profile) throw unauthorized('Profile no longer exists', { code: 'invalid_grant' });

      if (row.used_at) return this.replayRotatedRefreshToken(row, session, profile);

      const now = this.now();
      const ttlDays = session.refresh_ttl_days || this.config.refreshTokenTtlDays;
      const nextRefresh = `rt_${randomToken(32)}`;
      const nextHash = await sha256Hex(nextRefresh);
      const nextId = randomId('rft');
      const nextExpiresAt = addDays(nowIso(now), ttlDays);
      const sealed = await this.sealRefreshToken(nextRefresh, nextId);

      // Insert the successor before claiming the old token: a concurrent
      // duplicate that loses the claim can immediately read and return it.
      await this.db.execute(
        `INSERT INTO refresh_tokens (id, session_id, token_hash, issued_at, expires_at, token_sealed)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [nextId, session.id, nextHash, nowIso(now), nextExpiresAt, sealed],
      );
      const changed = await this.db.execute(
        'UPDATE refresh_tokens SET used_at = ?, replaced_by = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [nowIso(now), nextId, row.id],
      );
      if (changed === 0) {
        await this.db.execute('DELETE FROM refresh_tokens WHERE id = ? AND used_at IS NULL', [nextId]);
        continue;
      }
      await this.db.execute('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', [
        nowIso(now),
        addDays(nowIso(now), ttlDays),
        session.id,
      ]);

      const refreshed: SessionRow = { ...session, last_seen_at: nowIso(now) };
      const accessToken = await this.createAccessToken(refreshed, profile.id);
      return {
        accessToken,
        refreshToken: nextRefresh,
        tokenType: 'Bearer',
        expiresIn: this.config.accessTokenTtlSeconds,
        refreshExpiresIn: ttlDays * 24 * 60 * 60,
        sessionId: session.id,
        profile: toProfile(profile),
        session: toSessionInfo(refreshed, true),
      };
    }
    throw unauthorized('Refresh token is busy; retry the request', { code: 'invalid_grant' });
  }

  /**
   * A used refresh token may only be presented again while its direct
   * successor has never been used (for example the response was lost in
   * transit or OkHttp retried the POST). Return that same successor; once the
   * successor has itself been rotated, the old token is a genuine replay and
   * revokes the session family.
   */
  private async replayRotatedRefreshToken(row: RefreshTokenRow, session: SessionRow, profile: ProfileRow): Promise<AuthTokens> {
    const now = this.now();
    const replacement = row.replaced_by
      ? await this.db.queryOne<RefreshTokenRow>('SELECT * FROM refresh_tokens WHERE id = ?', [row.replaced_by])
      : null;
    if (
      !replacement
      || replacement.session_id !== row.session_id
      || replacement.used_at !== null
      || replacement.revoked_at !== null
      || isPast(replacement.expires_at, nowIso(now))
      || !replacement.token_sealed
    ) {
      await this.revokeSession(row.session_id, 'refresh_token_reuse');
      throw unauthorized('Refresh token was already used', { code: 'invalid_grant' });
    }
    let refreshToken: string;
    try {
      refreshToken = await this.openRefreshToken(replacement.token_sealed, replacement.id);
    } catch {
      await this.revokeSession(row.session_id, 'refresh_token_reuse');
      throw unauthorized('Refresh token was already used', { code: 'invalid_grant' });
    }
    const ttlDays = session.refresh_ttl_days || this.config.refreshTokenTtlDays;
    await this.db.execute('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', [
      nowIso(now),
      addDays(nowIso(now), ttlDays),
      session.id,
    ]);
    const refreshed: SessionRow = { ...session, last_seen_at: nowIso(now) };
    const accessToken = await this.createAccessToken(refreshed, profile.id);
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.config.accessTokenTtlSeconds,
      refreshExpiresIn: ttlDays * 24 * 60 * 60,
      sessionId: session.id,
      profile: toProfile(profile),
      session: toSessionInfo(refreshed, true),
    };
  }

  /** Validates a bearer access token and returns the caller's identity. */
  async authenticate(accessToken: string): Promise<AuthContext> {
    const token = accessToken.trim();
    if (!token) throw unauthorized('Missing access token');

    let payload: Record<string, unknown>;
    try {
      payload = await verifyHs256(token, this.config.tokenSecret);
    } catch {
      throw unauthorized('Invalid or expired access token', { code: 'invalid_token' });
    }

    if (payload.iss !== 'nemesis' || payload.typ !== 'access') {
      throw unauthorized('Invalid access token', { code: 'invalid_token' });
    }
    const jti = typeof payload.jti === 'string' ? payload.jti : '';
    const sessionId = typeof payload.sid === 'string' ? payload.sid : '';
    const profileId = typeof payload.pid === 'string' ? payload.pid : '';
    const subject = typeof payload.sub === 'string' ? payload.sub : '';
    if (!jti || !sessionId || !profileId || !subject) {
      throw unauthorized('Invalid access token', { code: 'invalid_token' });
    }

    const revoked = await this.db.queryOne<{ jti: string }>('SELECT jti FROM revoked_access_tokens WHERE jti = ?', [jti]);
    if (revoked) throw unauthorized('Access token revoked', { code: 'token_revoked' });

    const session = await this.db.queryOne<SessionRow>('SELECT * FROM sessions WHERE id = ?', [sessionId]);
    if (!session || session.revoked_at) throw unauthorized('Session revoked', { code: 'session_revoked' });
    if (isPast(session.expires_at, this.nowString())) throw unauthorized('Session expired', { code: 'session_expired' });

    const membership = await this.db.queryOne<MembershipRow>(
      'SELECT * FROM profile_members WHERE profile_id = ? AND subject = ?',
      [profileId, subject],
    );
    if (!membership) throw forbidden('This profile is no longer shared with this account');

    await this.touchSession(sessionId);

    const exp = typeof payload.exp === 'number' ? payload.exp : Math.floor(this.now().getTime() / 1000);
    return {
      profileId,
      subject,
      email: session.email,
      sessionId,
      jti,
      role: membership.role === 'owner' ? 'owner' : 'member',
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  async logout(auth: AuthContext, reason = 'logout'): Promise<void> {
    await this.revokeSession(auth.sessionId, reason, auth.jti, auth.expiresAt);
  }

  async revokeSession(sessionId: string, reason: string, jti?: string, accessExpiresAt?: string): Promise<void> {
    const now = this.nowString();
    const session = await this.db.queryOne<SessionRow>('SELECT * FROM sessions WHERE id = ?', [sessionId]);
    if (!session) return;
    if (!session.revoked_at) {
      await this.db.execute('UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL', [
        now,
        reason,
        sessionId,
      ]);
    }
    await this.db.execute(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL',
      [now, sessionId],
    );
    if (jti && accessExpiresAt) {
      await this.db.execute(
        'INSERT OR REPLACE INTO revoked_access_tokens (jti, session_id, expires_at, revoked_at) VALUES (?, ?, ?, ?)',
        [jti, sessionId, accessExpiresAt, now],
      );
    }
  }

  async listSessions(profileId: string, currentSessionId: string): Promise<SessionInfo[]> {
    const rows = await this.db.query<SessionRow>(
      `SELECT * FROM sessions
        WHERE profile_id = ? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY last_seen_at DESC`,
      [profileId, this.nowString()],
    );
    return rows.map((row) => toSessionInfo(row, row.id === currentSessionId));
  }

  async revokeSessionForProfile(profileId: string, sessionId: string): Promise<void> {
    const session = await this.db.queryOne<SessionRow>('SELECT * FROM sessions WHERE id = ? AND profile_id = ?', [
      sessionId,
      profileId,
    ]);
    if (!session) throw notFound('Session not found');
    await this.revokeSession(sessionId, 'revoked_by_user');
  }

  // ---------------------------------------------------------- device pairing

  async startDeviceCode(input: { deviceName?: string | null; platform?: string | null }): Promise<DeviceCodeStart> {
    const now = this.now();
    const normalized = normalizeUserCode(generateUserCode());
    const deviceCode = `dc_${randomToken(24)}`;
    const expiresAt = addSeconds(nowIso(now), this.config.deviceCodeTtlSeconds);

    await this.db.execute(
      `INSERT INTO device_codes (device_code, user_code, device_name, platform, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      [deviceCode, normalized, input.deviceName ?? null, input.platform ?? null, nowIso(now), expiresAt],
    );

    const userCode = formatUserCode(normalized);
    // A Home Assistant panel link wins: it signs the phone in through Home
    // Assistant. The /device page on the remote HTTPS port offers no browser
    // sign-in (no console, ingress or development login there), so it is only
    // the fallback when no panel link is known.
    const pairingUrl = this.config.pairingUrl;
    const base = this.config.remoteBaseUrl || this.config.publicBaseUrl;
    return {
      deviceCode,
      userCode,
      verificationUri: pairingUrl ?? `${base}/device`,
      verificationUriComplete: pairingUrl ?? `${base}/device?code=${encodeURIComponent(userCode)}`,
      interval: this.config.devicePollIntervalSeconds,
      expiresIn: this.config.deviceCodeTtlSeconds,
      expiresAt,
    };
  }

  /** Devices waiting for approval right now, newest first, so a signed-in user can approve without typing the code. */
  async listPendingDeviceCodes(auth: AuthContext): Promise<
    {
      userCode: string; deviceName: string | null; platform: string | null; createdAt: string; expiresAt: string;
      /** Profile the device is linked to unless the approver picks their own. */
      profileName: string; ownProfile: boolean;
    }[]
  > {
    const rows = await this.db.query<DeviceCodeRow>(
      `SELECT * FROM device_codes WHERE status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 10`,
      [this.nowString()],
    );
    return Promise.all(rows.map(async (row) => {
      const target = await this.pairingTarget(auth, row.platform);
      return {
        userCode: formatUserCode(row.user_code),
        deviceName: row.device_name,
        platform: row.platform,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        profileName: target.profile.name,
        ownProfile: target.profile.id === auth.profileId,
      };
    }));
  }

  /**
   * TVs and tablets go to the master profile, whoever approves them; browsers
   * go to the approver's own profile. Only Home Assistant users may link a
   * player to a master profile they do not belong to.
   */
  private async pairingTarget(
    auth: AuthContext,
    platform: string | null,
    own = false,
  ): Promise<{ profile: Profile; subject: string }> {
    const master = own || !PLAYER_PLATFORMS.has(platform ?? '')
      ? null
      : await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE is_master = 1');
    if (master && master.id !== auth.profileId) {
      const member = await this.db.queryOne<MembershipRow>(
        'SELECT * FROM profile_members WHERE profile_id = ? AND subject = ?',
        [master.id, auth.subject],
      );
      if (member) return { profile: toProfile(master), subject: auth.subject };
      if (auth.subject.startsWith('ha:')) return { profile: toProfile(master), subject: SHARED_PLAYERS_SUBJECT };
    }
    return { profile: await this.getProfile(auth.profileId), subject: auth.subject };
  }

  async approveDeviceCode(
    auth: AuthContext,
    userCode: string,
    options: { ownProfile?: boolean } = {},
  ): Promise<{ userCode: string; profileId: string; profileName: string }> {
    const normalized = normalizeUserCode(userCode);
    if (normalized.length < 6) throw badRequest('userCode is invalid');

    const row = await this.db.queryOne<DeviceCodeRow>('SELECT * FROM device_codes WHERE user_code = ?', [normalized]);
    if (!row) throw notFound('Unknown pairing code');
    if (isPast(row.expires_at, this.nowString())) throw gone('Pairing code expired');
    if (row.status !== 'pending') throw conflict(`Pairing code is already ${row.status}`);

    const { profile, subject } = await this.pairingTarget(auth, row.platform, options.ownProfile);
    if (subject === SHARED_PLAYERS_SUBJECT) {
      await this.db.execute(
        `INSERT OR IGNORE INTO profile_members (profile_id, subject, email, role, created_at, last_used_at)
         VALUES (?, ?, NULL, 'member', ?, NULL)`,
        [profile.id, subject, this.nowString()],
      );
    }

    const changed = await this.db.execute(
      `UPDATE device_codes
          SET status = 'approved', subject = ?, email = ?, profile_id = ?, approved_at = ?
        WHERE device_code = ? AND status = 'pending'`,
      [subject, subject === auth.subject ? auth.email : null, profile.id, this.nowString(), row.device_code],
    );
    if (changed === 0) throw conflict('Pairing code was already used');

    return { userCode: formatUserCode(normalized), profileId: profile.id, profileName: profile.name };
  }

  /**
   * Polls a device code. Returns `null` while pending; throws while denied or
   * expired; returns tokens exactly once after approval.
   */
  async pollDeviceCode(deviceCode: string): Promise<LoginResult | null> {
    const row = await this.db.queryOne<DeviceCodeRow>('SELECT * FROM device_codes WHERE device_code = ?', [deviceCode]);
    if (!row) throw notFound('Unknown device code');
    if (isPast(row.expires_at, this.nowString()) && row.status !== 'consumed') throw gone('Device code expired');

    if (row.status === 'pending') {
      await this.db.execute('UPDATE device_codes SET last_polled_at = ? WHERE device_code = ?', [
        this.nowString(),
        deviceCode,
      ]);
      return null;
    }
    if (row.status === 'denied') throw forbidden('Pairing was denied');
    if (row.status === 'consumed') throw conflict('Device code already used');
    if (!row.subject || !row.profile_id) throw conflict('Device code is not fully approved');

    const consumed = await this.db.execute(
      `UPDATE device_codes SET status = 'consumed', consumed_at = ?
        WHERE device_code = ? AND status = 'approved'`,
      [this.nowString(), deviceCode],
    );
    if (consumed === 0) throw conflict('Device code already used');

    const profile = await this.db.queryOne<ProfileRow>('SELECT * FROM profiles WHERE id = ?', [row.profile_id]);
    if (!profile) throw notFound('Profile not found');

    const session = await this.createSession({
      profileId: row.profile_id,
      subject: row.subject,
      email: row.email,
      deviceName: row.device_name,
      platform: row.platform,
      // Paired TVs/tablets stay signed in for months, not weeks; they have
      // no convenient re-login path. Web sessions keep the default.
      refreshTtlDays: DEVICE_SESSION_REFRESH_TTL_DAYS,
    });
    await this.touchMembership(row.profile_id, row.subject);
    const tokens = await this.issueTokens(session, profile);
    const profiles = await this.listProfiles(row.subject);
    return { ...tokens, profiles };
  }

  // ---------------------------------------------------------------- helpers

  async assertOwner(profileId: string, subject: string): Promise<void> {
    const membership = await this.db.queryOne<MembershipRow>(
      'SELECT * FROM profile_members WHERE profile_id = ? AND subject = ?',
      [profileId, subject],
    );
    if (!membership) throw forbidden('Not a member of this profile');
    if (membership.role !== 'owner') throw forbidden('Only a profile owner can do that');
  }

  /** Housekeeping for expired sessions, tokens and device codes. */
  async cleanup(): Promise<{ sessions: number; refreshTokens: number; deviceCodes: number; revocations: number }> {
    const now = this.nowString();
    const sessions = await this.db.execute('DELETE FROM sessions WHERE expires_at < ?', [now]);
    const refreshTokens = await this.db.execute('DELETE FROM refresh_tokens WHERE expires_at < ?', [now]);
    const deviceCodes = await this.db.execute('DELETE FROM device_codes WHERE expires_at < ?', [now]);
    const revocations = await this.db.execute('DELETE FROM revoked_access_tokens WHERE expires_at < ?', [now]);
    return { sessions, refreshTokens, deviceCodes, revocations };
  }

  private async touchMembership(profileId: string, subject: string): Promise<void> {
    await this.db.execute('UPDATE profile_members SET last_used_at = ? WHERE profile_id = ? AND subject = ?', [
      this.nowString(),
      profileId,
      subject,
    ]);
  }

  private async touchSession(sessionId: string): Promise<void> {
    // Writing on every request is wasteful; refresh at most every 5 minutes.
    const threshold = addSeconds(this.nowString(), -5 * 60);
    await this.db.execute('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?', [
      this.nowString(),
      sessionId,
      threshold,
    ]);
  }
}

function toProfile(row: ProfileRow): Profile {
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar,
    isDefault: row.is_default === 1,
    isMaster: row.is_master === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSessionInfo(row: SessionRow, current: boolean): SessionInfo {
  return {
    id: row.id,
    deviceName: row.device_name,
    platform: row.platform,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    current,
  };
}

function formatUserCode(normalized: string): string {
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

function deriveProfileName(name: string | null, email: string | null): string {
  if (name && name.trim()) return name.trim().slice(0, 80);
  if (email) {
    const local = email.split('@')[0];
    if (local) return local.slice(0, 80);
  }
  return 'My Profile';
}

/**
 * Access token payload shape, exported for tests and tooling. The server only
 * ever verifies these tokens; it does not accept foreign JWTs.
 */
export interface AccessTokenPayload {
  iss: 'nemesis';
  typ: 'access';
  sub: string;
  pid: string;
  sid: string;
  jti: string;
  email: string | null;
  iat: number;
  exp: number;
}

/** Re-exported for tests that mint tokens directly. */
export { decodeJwt };
