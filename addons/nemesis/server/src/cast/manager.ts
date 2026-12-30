/** Owns active Google Cast sessions, subtitle documents, intro/recap skipping and their public URLs. */
import { randomBytes } from 'node:crypto';
import type { CastDevice } from './discovery.js';
import type { CastClientLike } from './client.js';
import { CastClient } from './client.js';
import { normalizeCues, toWebVtt, castLanguage, castLanguageName, type Cue } from './vtt.js';
import { logError, logEvent } from '../logs/index.js';

export type SkipMode = 'auto' | 'button' | 'off';

export interface CastMarker {
  kind: string;
  start: number;
  end: number;
}

export interface CastSkipInfo {
  kind?: string;
  from: number;
  to: number;
  at: string;
}

export interface CastSessionView {
  id: string;
  device: { id: string; name: string; model: string };
  title: string;
  subtitle: boolean;
  position: number;
  startedAt: string;
  playerId?: string;
  skipMode: SkipMode;
  lastSkip?: CastSkipInfo;
  markers?: CastMarker[];
}

export interface PreparedCastMedia {
  ticket: string;
  cues: Cue[];
  lang?: string;
  title?: string;
  markers?: CastMarker[];
}

export interface CastManagerDeps {
  discovery: {
    list(refresh?: boolean): Promise<CastDevice[]>;
    find(selector: string | undefined, refresh?: boolean): Promise<CastDevice | undefined>;
  };
  /** LAN-reachable base URL of this server (the Cast device fetches from it). */
  baseUrl: () => string;
  entryExists?: (ticket: string) => boolean;
  /** False when the open stream is above the 1080p limit for casting. */
  castable?: (ticket: string) => Promise<boolean>;
  closeEntry?: (ticket: string) => void;
  prepareMedia?: (profileId: string, input: { id: string; type?: string; position: number; title?: string }) => Promise<PreparedCastMedia>;
  clientFactory?: (device: CastDevice) => CastClientLike;
  now?: () => Date;
  token?: () => string;
  /** How often an auto-skip session polls the Cast device's playback position. */
  pollMs?: number;
}

export class CastError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'CastError';
  }
}

interface InternalSession extends CastSessionView {
  profileId: string;
  ticket?: string;
  ownsTicket: boolean;
  client: CastClientLike;
  subtitleToken?: string;
  contentId: string;
  contentType: string;
  subtitleLang?: string;
  subtitleName: string;
  markers: CastMarker[];
  played: Set<string>;
  controller?: NodeJS.Timeout;
  controllerBusy?: boolean;
  reloading?: boolean;
}

type StartInput = {
  device?: string;
  title?: string;
  position?: number;
  cues?: unknown;
  lang?: string;
  ticket?: string;
  url?: string;
  markers?: unknown;
  mode?: string;
};

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function mimeForUrl(raw: string): string | null {
  let path = raw;
  try { path = new URL(raw).pathname; } catch { return null; }
  const lower = path.toLowerCase();
  if (lower.endsWith('.m3u8')) return 'application/x-mpegURL';
  if (lower.endsWith('.mpd')) return 'application/dash+xml';
  if (lower.endsWith('.webm')) return 'video/webm';
  return 'video/mp4';
}

export function normalizeMarkers(input: unknown): CastMarker[] {
  if (!Array.isArray(input)) return [];
  const markers: CastMarker[] = [];
  for (const raw of input.slice(0, 100)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const kind = typeof item.kind === 'string' ? item.kind.trim().slice(0, 32).toLowerCase() : '';
    const start = Number(item.start);
    const end = Number(item.end);
    if (!kind || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (start < 0 || end <= start || end < 5 || end - start < 1 || end - start > 600) continue;
    markers.push({ kind, start, end });
  }
  return markers.sort((a, b) => a.start - b.start).slice(0, 50);
}

function skipModeFrom(value: string | undefined): SkipMode {
  return value === 'button' || value === 'off' ? value : 'auto';
}

export class CastManager {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly subtitles = new Map<string, string>();
  private readonly now: () => Date;
  private readonly clientFactory: (device: CastDevice) => CastClientLike;
  private readonly token: () => string;
  private readonly pollMs: number;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(private readonly deps: CastManagerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.clientFactory = deps.clientFactory ?? (device => new CastClient(device));
    this.token = deps.token ?? (() => randomBytes(24).toString('hex'));
    this.pollMs = deps.pollMs ?? 1000;
    this.cleanupTimer = setInterval(() => this.sweep(), 60_000);
    this.cleanupTimer.unref?.();
  }

  private sweep(): void {
    const cutoff = this.now().getTime() - SESSION_TTL_MS;
    for (const session of this.sessions.values()) {
      if (Date.parse(session.startedAt) < cutoff) void this.stopSession(session, false).catch(() => undefined);
    }
  }

  private baseUrl(): string {
    const base = this.deps.baseUrl().trim().replace(/\/+$/, '');
    if (!base) throw new CastError('The server has no home network address for Cast devices to reach.', 503);
    return base;
  }

  private publicView(session: InternalSession): CastSessionView {
    return {
      id: session.id,
      device: { id: session.device.id, name: session.device.name, model: session.device.model },
      title: session.title,
      subtitle: session.subtitle,
      position: session.position,
      startedAt: session.startedAt,
      skipMode: session.skipMode,
      ...(session.playerId ? { playerId: session.playerId } : {}),
      ...(session.lastSkip ? { lastSkip: session.lastSkip } : {}),
      ...(session.markers.length ? { markers: session.markers } : {}),
    };
  }

  async devices(refresh = false): Promise<CastDevice[]> {
    try {
      return await this.deps.discovery.list(refresh);
    } catch {
      return [];
    }
  }

  private async chooseDevice(selector: string | undefined, refresh = false): Promise<CastDevice> {
    const device = await this.deps.discovery.find(selector, refresh);
    if (device) return device;
    if (selector && selector.trim()) {
      const available = await this.deps.discovery.list(refresh).catch(() => []);
      const names = available.map(item => item.name).join(', ');
      throw new CastError(`No Google Cast device named "${selector}" was found${names ? `. Available: ${names}` : ''}.`, 404);
    }
    throw new CastError('No Google Cast devices were found on the home network.', 404);
  }

  private storeSubtitles(cues: Cue[]): { token: string } | null {
    if (!cues.length) return null;
    const vtt = toWebVtt(cues);
    if (vtt === 'WEBVTT\n\n') return null;
    const token = this.token();
    this.subtitles.set(token, vtt);
    return { token };
  }

  private subtitleUrl(token: string): string {
    return `${this.baseUrl()}/api/cast/subtitles/${token}.vtt`;
  }

  private clearRuntime(session: InternalSession): void {
    if (session.controller) {
      clearInterval(session.controller);
      session.controller = undefined;
    }
    session.controllerBusy = false;
  }

  private async loadSession(
    profileId: string,
    device: CastDevice,
    input: { title: string; position: number; cues: Cue[]; lang?: string; markers?: CastMarker[]; mode?: SkipMode },
    source: { contentId: string; contentType: string },
    ticket: string | undefined,
    ownsTicket: boolean,
    playerId?: string,
  ): Promise<CastSessionView> {
    const base = this.baseUrl();
    const subtitles = this.storeSubtitles(input.cues);
    const sessionId = `cast_${randomBytes(12).toString('hex')}`;
    const client = this.clientFactory(device);
    const markers = normalizeMarkers(input.markers ?? []);
    const session: InternalSession = {
      id: sessionId,
      device: { id: device.id, name: device.name, model: device.model },
      title: input.title,
      subtitle: !!subtitles,
      position: Math.max(0, input.position || 0),
      startedAt: this.now().toISOString(),
      profileId,
      ...(playerId ? { playerId } : {}),
      ...(ticket ? { ticket } : {}),
      ownsTicket,
      client,
      contentId: source.contentId,
      contentType: source.contentType,
      subtitleLang: input.lang,
      subtitleName: castLanguageName(input.lang),
      markers,
      skipMode: input.mode ?? 'auto',
      played: new Set<string>(),
      ...(subtitles ? { subtitleToken: subtitles.token } : {}),
    };
    const cleanupFailure = () => {
      if (subtitles) this.subtitles.delete(subtitles.token);
      this.clearRuntime(session);
      try { client.close(); } catch { /* ignore */ }
      if (ownsTicket && ticket) this.deps.closeEntry?.(ticket);
    };
    client.onClosed = () => {
      if (this.sessions.get(sessionId) === session) {
        this.clearRuntime(session);
        this.subtitles.delete(session.subtitleToken ?? '');
        if (ownsTicket && session.ticket) this.deps.closeEntry?.(session.ticket);
        this.sessions.delete(sessionId);
      }
    };
    try {
      await client.load({
        contentId: source.contentId,
        contentType: source.contentType,
        title: input.title,
        position: session.position,
        autoplay: true,
        ...(subtitles ? {
          subtitles: {
            url: `${base}/api/cast/subtitles/${subtitles.token}.vtt`,
            language: castLanguage(input.lang),
            name: session.subtitleName,
          },
        } : {}),
      });
    } catch (error) {
      cleanupFailure();
      logError('cast', 'Cast load failed', error, {
        device: device.name, host: device.host, title: input.title, profileId, ownsTicket,
        subtitles: !!subtitles, markers: markers.length,
      });
      const message = error instanceof Error && error.message ? error.message : 'Could not start casting on this device.';
      throw new CastError(message, 502);
    }
    this.sessions.set(sessionId, session);
    if (session.markers.length && session.skipMode === 'auto') this.startController(session);
    return this.publicView(session);
  }

  private startController(session: InternalSession): void {
    if (session.controller || !session.client.getStatus) return;
    const tick = async () => {
      if (this.sessions.get(session.id) !== session || session.reloading || session.controllerBusy) return;
      session.controllerBusy = true;
      try {
        const status = await session.client.getStatus?.();
        if (!status) return;
        if (typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)) {
          session.position = status.currentTime;
        }
        if (session.skipMode !== 'auto' || status.playerState !== 'PLAYING') return;
        const position = typeof status.currentTime === 'number' ? status.currentTime : null;
        if (position === null) return;
        const part = session.markers.find(marker => position >= marker.start && position < marker.end - 0.3);
        if (!part || session.played.has(part.kind) || !session.client.seek) return;
        session.played.add(part.kind);
        try {
          await session.client.seek(part.end);
        } catch (error) {
          session.played.delete(part.kind);
          logEvent('cast', 'warn', 'Cast auto-skip seek failed', {
            device: session.device.name, sessionId: session.id, kind: part.kind, from: position, to: part.end,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        session.position = part.end;
        session.lastSkip = { kind: part.kind, from: position, to: part.end, at: this.now().toISOString() };
      } catch {
        // Playback-position polling is best effort; the next tick tries again.
      } finally {
        session.controllerBusy = false;
      }
    };
    session.controller = setInterval(() => { void tick(); }, this.pollMs);
    session.controller.unref?.();
    void tick();
  }

  /** Starts casting a stream already opened by the browser web player. */
  async startFromPlayer(profileId: string, input: StartInput): Promise<CastSessionView> {
    const cues = normalizeCues(input.cues);
    const title = (input.title || '').trim() || 'AtlasMedia';
    const position = Math.max(0, Number(input.position) || 0);
    let contentId: string;
    let contentType: string;
    let ticket: string | undefined;
    const base = this.baseUrl();
    if (input.ticket && typeof input.ticket === 'string') {
      ticket = input.ticket;
      if (this.deps.entryExists && !this.deps.entryExists(ticket)) {
        throw new CastError('This stream is no longer open. Start playback again and then cast.', 410);
      }
      if (this.deps.castable && !(await this.deps.castable(ticket).catch(() => false))) {
        throw new CastError('Casting is limited to streams up to 1080p.', 409);
      }
      contentId = `${base}/api/web/media/${encodeURIComponent(ticket)}/index.m3u8`;
      contentType = 'application/x-mpegURL';
    } else if (input.url && typeof input.url === 'string' && /^https:\/\//i.test(input.url)) {
      contentId = input.url;
      const mime = mimeForUrl(input.url);
      if (!mime) throw new CastError('Only HTTPS video URLs can be cast directly.', 400);
      contentType = mime;
    } else {
      throw new CastError('Play an AtlasMedia stream or an HTTPS video URL before casting.', 400);
    }
    const device = await this.chooseDevice(input.device);
    return this.loadSession(
      profileId,
      device,
      {
        title, position, cues,
        lang: input.lang,
        markers: normalizeMarkers(input.markers),
        mode: skipModeFrom(input.mode),
      },
      { contentId, contentType },
      ticket,
      false,
    );
  }

  /** Resolves a title server-side (Home Assistant cast) and sends it to a Cast device. */
  async startFromMedia(profileId: string, input: { id: string; type?: string; position?: number; title?: string; device?: string; playerId?: string; mode?: string }): Promise<CastSessionView> {
    if (!this.deps.prepareMedia) throw new CastError('Casting streams is unavailable on this server.', 503);
    const id = (input.id || '').trim();
    if (!id) throw new CastError('Play a title first, or pass a media id such as tt1219024.', 400);
    const device = await this.chooseDevice(input.device);
    const position = Math.max(0, Number(input.position) || 0);
    let prepared: PreparedCastMedia;
    try {
      prepared = await this.deps.prepareMedia(profileId, {
        id,
        ...(input.type ? { type: input.type } : {}),
        position,
        ...(input.title ? { title: input.title } : {}),
      });
    } catch (error) {
      if (error instanceof CastError) throw error;
      const message = error instanceof Error ? error.message : 'Could not prepare this stream.';
      throw new CastError(message, 502);
    }
    const base = this.baseUrl();
    return this.loadSession(
      profileId,
      device,
      {
        title: (prepared.title || input.title || id).trim(),
        position,
        cues: normalizeCues(prepared.cues),
        lang: prepared.lang,
        markers: normalizeMarkers(prepared.markers),
        mode: skipModeFrom(input.mode),
      },
      { contentId: `${base}/api/web/media/${encodeURIComponent(prepared.ticket)}/index.m3u8`, contentType: 'application/x-mpegURL' },
      prepared.ticket,
      true,
      input.playerId,
    );
  }

  private requireSession(profileId: string, sessionId: string): InternalSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.profileId !== profileId) throw new CastError('Casting session not found.', 404);
    return session;
  }

  /**
   * Replaces the active WebVTT document. When reload is requested (or subtitles
   * did not exist yet), the receiver is LOADed again at the current position so
   * it fetches the new track URL.
   */
  async updateSubtitles(
    profileId: string,
    sessionId: string,
    cuesInput: unknown,
    options: { reload?: boolean; lang?: string } = {},
  ): Promise<{ updated: boolean; reloaded: boolean }> {
    const session = this.requireSession(profileId, sessionId);
    if (options.lang) {
      session.subtitleLang = options.lang;
      session.subtitleName = castLanguageName(options.lang);
    }
    const cues = normalizeCues(cuesInput);
    if (!cues.length) return { updated: false, reloaded: false };
    const vtt = toWebVtt(cues);
    if (vtt === 'WEBVTT\n\n') return { updated: false, reloaded: false };
    const needsReload = options.reload === true || !session.subtitleToken;
    if (!needsReload && session.subtitleToken) {
      this.subtitles.set(session.subtitleToken, vtt);
      return { updated: true, reloaded: false };
    }
    const oldToken = session.subtitleToken;
    const newToken = this.token();
    this.subtitles.set(newToken, vtt);
    const status = await session.client.getStatus?.().catch(() => null);
    const position = status && typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)
      ? status.currentTime : session.position;
    session.reloading = true;
    try {
      await session.client.load({
        contentId: session.contentId,
        contentType: session.contentType,
        title: session.title,
        position,
        autoplay: true,
        subtitles: {
          url: this.subtitleUrl(newToken),
          language: castLanguage(session.subtitleLang),
          name: session.subtitleName || 'Subtitles',
        },
      });
    } catch (error) {
      this.subtitles.delete(newToken);
      logError('cast', 'Cast subtitle reload failed', error, {
        device: session.device.name, sessionId: session.id, title: session.title,
        profileId, position, subtitleLang: session.subtitleLang,
      });
      const message = error instanceof Error && error.message ? error.message : 'Could not refresh subtitles on the Cast device.';
      throw new CastError(message, 502);
    } finally {
      session.reloading = false;
    }
    if (oldToken && oldToken !== newToken) this.subtitles.delete(oldToken);
    session.subtitleToken = newToken;
    session.subtitle = true;
    session.position = position;
    return { updated: true, reloaded: true };
  }

  /** Skips the marker at the Cast device's current position, or 90 seconds when none matches. */
  async skip(profileId: string, sessionId: string): Promise<{ skipped: boolean; kind?: string; from: number; to: number }> {
    const session = this.requireSession(profileId, sessionId);
    if (!session.client.seek) throw new CastError('This Cast session cannot seek.', 503);
    const status = await session.client.getStatus?.().catch(() => null);
    const from = status && typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)
      ? status.currentTime : session.position;
    const part = session.markers.find(marker => from >= marker.start && from < marker.end - 0.3);
    const to = part ? part.end : from + 90;
    if (part) session.played.add(part.kind);
    try {
      await session.client.seek(to);
    } catch (error) {
      if (part) session.played.delete(part.kind);
      logError('cast', 'Cast manual skip failed', error, {
        device: session.device.name, sessionId: session.id, from, to, kind: part?.kind,
      });
      const message = error instanceof Error && error.message ? error.message : 'The Cast device could not seek.';
      throw new CastError(message, 502);
    }
    session.position = to;
    session.lastSkip = {
      ...(part ? { kind: part.kind } : {}),
      from, to, at: this.now().toISOString(),
    };
    return { skipped: true, ...(part ? { kind: part.kind } : {}), from, to };
  }

  /** Current payload for one session, refreshing position/playerState from the Cast device. */
  async detail(profileId: string, sessionId: string): Promise<CastSessionView & { currentTime: number; duration: number | null; playerState: string }> {
    const session = this.requireSession(profileId, sessionId);
    const status = await session.client.getStatus?.().catch(() => null);
    if (status && typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)) {
      session.position = status.currentTime;
    }
    return {
      ...this.publicView(session),
      currentTime: typeof status?.currentTime === 'number' ? status.currentTime : session.position,
      duration: typeof status?.duration === 'number' ? status.duration : null,
      playerState: status?.playerState ?? 'UNKNOWN',
    };
  }

  async setPlayback(profileId: string, sessionId: string, playing: boolean): Promise<{ playing: boolean; playerState: string; currentTime: number }> {
    const session = this.requireSession(profileId, sessionId);
    const command = playing ? session.client.play : session.client.pause;
    if (!command) throw new CastError('This Cast session cannot change playback state.', 503);
    try {
      const status = await command.call(session.client);
      if (status && typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)) {
        session.position = status.currentTime;
      }
      return {
        playing,
        playerState: status?.playerState ?? (playing ? 'PLAYING' : 'PAUSED'),
        currentTime: typeof status?.currentTime === 'number' ? status.currentTime : session.position,
      };
    } catch (error) {
      logError('cast', playing ? 'Cast play failed' : 'Cast pause failed', error, {
        device: session.device.name, sessionId: session.id, profileId,
      });
      const message = error instanceof Error && error.message ? error.message : 'The Cast device could not change playback.';
      throw new CastError(message, 502);
    }
  }

  async seek(profileId: string, sessionId: string, positionInput: number): Promise<{ position: number }> {
    const session = this.requireSession(profileId, sessionId);
    if (!session.client.seek) throw new CastError('This Cast session cannot seek.', 503);
    const position = Math.max(0, Number(positionInput) || 0);
    try {
      await session.client.seek(position);
    } catch (error) {
      logError('cast', 'Cast seek failed', error, {
        device: session.device.name, sessionId: session.id, position,
      });
      const message = error instanceof Error && error.message ? error.message : 'The Cast device could not seek.';
      throw new CastError(message, 502);
    }
    session.position = position;
    return { position };
  }

  subtitleDocument(token: string): string | null {
    return this.subtitles.get(token) ?? null;
  }

  private async stopSession(session: InternalSession, sendStop: boolean): Promise<void> {
    if (this.sessions.get(session.id) !== session) return;
    this.clearRuntime(session);
    this.sessions.delete(session.id);
    if (session.subtitleToken) this.subtitles.delete(session.subtitleToken);
    try {
      if (sendStop) await session.client.stop();
    } catch { /* best effort */ }
    try { session.client.close(); } catch { /* ignore */ }
    if (session.ownsTicket && session.ticket) this.deps.closeEntry?.(session.ticket);
  }

  async stop(profileId: string, sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.profileId !== profileId) throw new CastError('Casting session not found.', 404);
    await this.stopSession(session, true);
  }

  async stopForPlayer(playerId: string, sessionId?: string): Promise<{ stopped: number }> {
    const matches = [...this.sessions.values()].filter(session =>
      session.playerId === playerId && (!sessionId || session.id === sessionId));
    for (const session of matches) await this.stopSession(session, true);
    return { stopped: matches.length };
  }

  list(profileId: string): CastSessionView[] {
    return [...this.sessions.values()].filter(session => session.profileId === profileId).map(session => this.publicView(session));
  }

  listForPlayer(playerId: string): CastSessionView[] {
    return [...this.sessions.values()].filter(session => session.playerId === playerId).map(session => this.publicView(session));
  }

  shutdown(): void {
    clearInterval(this.cleanupTimer);
    for (const session of [...this.sessions.values()]) {
      this.clearRuntime(session);
      this.sessions.delete(session.id);
      if (session.subtitleToken) this.subtitles.delete(session.subtitleToken);
      try { session.client.close(); } catch { /* ignore */ }
    }
  }
}
