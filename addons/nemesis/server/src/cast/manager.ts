/** Owns active Google Cast sessions, subtitle documents and their public URLs. */
import { randomBytes } from 'node:crypto';
import type { CastDevice } from './discovery.js';
import type { CastClientLike } from './client.js';
import { CastClient } from './client.js';
import { normalizeCues, toWebVtt, castLanguage, castLanguageName, type Cue } from './vtt.js';

export interface CastSessionView {
  id: string;
  device: { id: string; name: string; model: string };
  title: string;
  subtitle: boolean;
  position: number;
  startedAt: string;
  playerId?: string;
}

export interface PreparedCastMedia {
  ticket: string;
  cues: Cue[];
  lang?: string;
  title?: string;
}

export interface CastManagerDeps {
  discovery: {
    list(refresh?: boolean): Promise<CastDevice[]>;
    find(selector: string | undefined, refresh?: boolean): Promise<CastDevice | undefined>;
  };
  /** LAN-reachable base URL of this server (the Cast device fetches from it). */
  baseUrl: () => string;
  entryExists?: (ticket: string) => boolean;
  closeEntry?: (ticket: string) => void;
  prepareMedia?: (profileId: string, input: { id: string; type?: string; position: number; title?: string }) => Promise<PreparedCastMedia>;
  clientFactory?: (device: CastDevice) => CastClientLike;
  now?: () => Date;
  token?: () => string;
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
}

type StartInput = {
  device?: string;
  title?: string;
  position?: number;
  cues?: unknown;
  lang?: string;
  ticket?: string;
  url?: string;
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

export class CastManager {
  private readonly sessions = new Map<string, InternalSession>();
  private readonly subtitles = new Map<string, string>();
  private readonly now: () => Date;
  private readonly clientFactory: (device: CastDevice) => CastClientLike;
  private readonly token: () => string;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(private readonly deps: CastManagerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.clientFactory = deps.clientFactory ?? (device => new CastClient(device));
    this.token = deps.token ?? (() => randomBytes(24).toString('hex'));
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
      ...(session.playerId ? { playerId: session.playerId } : {}),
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

  private async loadSession(
    profileId: string,
    device: CastDevice,
    input: { title: string; position: number; cues: Cue[]; lang?: string },
    source: { contentId: string; contentType: string },
    ticket: string | undefined,
    ownsTicket: boolean,
    playerId?: string,
  ): Promise<CastSessionView> {
    const base = this.baseUrl();
    const subtitles = this.storeSubtitles(input.cues);
    const sessionId = `cast_${randomBytes(12).toString('hex')}`;
    const client = this.clientFactory(device);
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
      ...(subtitles ? { subtitleToken: subtitles.token } : {}),
    };
    const cleanupFailure = () => {
      if (subtitles) this.subtitles.delete(subtitles.token);
      try { client.close(); } catch { /* ignore */ }
      if (ownsTicket && ticket) this.deps.closeEntry?.(ticket);
    };
    client.onClosed = () => {
      if (this.sessions.get(sessionId) === session) {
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
            name: castLanguageName(input.lang),
          },
        } : {}),
      });
    } catch (error) {
      cleanupFailure();
      const message = error instanceof Error && error.message ? error.message : 'Could not start casting on this device.';
      throw new CastError(message, 502);
    }
    this.sessions.set(sessionId, session);
    return this.publicView(session);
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
    return this.loadSession(profileId, device, { title, position, cues, lang: input.lang }, { contentId, contentType }, ticket, false);
  }

  /** Resolves a title server-side (Home Assistant cast) and sends it to a Cast device. */
  async startFromMedia(profileId: string, input: { id: string; type?: string; position?: number; title?: string; device?: string; playerId?: string }): Promise<CastSessionView> {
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
      },
      { contentId: `${base}/api/web/media/${encodeURIComponent(prepared.ticket)}/index.m3u8`, contentType: 'application/x-mpegURL' },
      prepared.ticket,
      true,
      input.playerId,
    );
  }

  /** Replaces the active WebVTT document (used while live subtitles/translation grow). */
  updateSubtitles(profileId: string, sessionId: string, cuesInput: unknown): { updated: boolean } {
    const session = this.sessions.get(sessionId);
    if (!session || session.profileId !== profileId) throw new CastError('Casting session not found.', 404);
    if (!session.subtitleToken) return { updated: false };
    const cues = normalizeCues(cuesInput);
    if (!cues.length) return { updated: false };
    const vtt = toWebVtt(cues);
    if (vtt === 'WEBVTT\n\n') return { updated: false };
    this.subtitles.set(session.subtitleToken, vtt);
    return { updated: true };
  }

  subtitleDocument(token: string): string | null {
    return this.subtitles.get(token) ?? null;
  }

  private async stopSession(session: InternalSession, sendStop: boolean): Promise<void> {
    if (this.sessions.get(session.id) !== session) return;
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
      this.sessions.delete(session.id);
      if (session.subtitleToken) this.subtitles.delete(session.subtitleToken);
      try { session.client.close(); } catch { /* ignore */ }
    }
  }
}
