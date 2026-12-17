import { frameCastMessage, unframeCastMessages } from './protocol.js';
import { TlsCastTransport, type CastTransport } from './transport.js';
import type { CastDevice } from './discovery.js';

export const NS_CONNECTION = 'urn:x-cast:com.google.cast.tp.connection';
export const NS_HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat';
export const NS_RECEIVER = 'urn:x-cast:com.google.cast.receiver';
export const NS_MEDIA = 'urn:x-cast:com.google.cast.media';
export const DEFAULT_MEDIA_RECEIVER = 'CC1AD845';
const SOURCE_ID = 'sender-0';
const RECEIVER_ID = 'receiver-0';
const USER_AGENT = 'AtlasMedia Server';

export interface CastLoadOptions {
  contentId: string;
  contentType: string;
  title?: string;
  position?: number;
  autoplay?: boolean;
  subtitles?: {
    url: string;
    language?: string;
    name?: string;
  };
}

export interface CastMediaStatus {
  mediaSessionId?: number;
  playerState?: string;
  currentTime?: number;
  duration?: number;
  playbackRate?: number;
  idleReason?: string;
}

export interface CastClientLike {
  onClosed?: () => void;
  load(options: CastLoadOptions): Promise<Record<string, unknown>>;
  stop(): Promise<void>;
  close(): void;
  getStatus?(): Promise<CastMediaStatus | null>;
  seek?(position: number): Promise<void>;
  play?(): Promise<CastMediaStatus | null>;
  pause?(): Promise<CastMediaStatus | null>;
}

export interface CastClientOptions {
  transport?: CastTransport;
  timeoutMs?: number;
  heartbeatMs?: number;
}

type Pending = {
  resolve: (payload: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  predicate: (payload: Record<string, unknown>) => boolean;
  timer: NodeJS.Timeout;
};

type AppInfo = { sessionId: string; transportId: string; appId: string };

/**
 * One Google Cast sender connection: LAUNCHes the Default Media Receiver and
 * LOADs an HLS/DASH/direct video with an optional side-loaded WebVTT track.
 */
export class CastClient implements CastClientLike {
  onClosed?: () => void;
  private readonly transport: CastTransport;
  private readonly timeoutMs: number;
  private readonly heartbeatMs: number;
  private readonly pending = new Map<number, Pending>();
  private recv: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private nextRequestId = 1;
  private app: AppInfo | null = null;
  private connected = false;
  private closed = false;
  private connectPromise: Promise<void> | null = null;
  private channelConnected = false;
  private heartbeat: NodeJS.Timeout | null = null;
  private mediaSessionId: number | null = null;
  private lastError: Error | null = null;

  constructor(private readonly device: CastDevice, options: CastClientOptions = {}) {
    this.transport = options.transport ?? new TlsCastTransport(device.host, device.port ?? 8009);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.heartbeatMs = options.heartbeatMs ?? 5_000;
    this.transport.onData(chunk => this.onData(chunk));
    this.transport.onClose(() => this.fail(new Error('The Cast device closed the connection.')));
    this.transport.onError(error => this.fail(error));
  }

  private async ensureConnected(): Promise<void> {
    if (this.closed) throw new Error('The Cast connection is closed.');
    if (this.connected) return;
    if (!this.connectPromise) {
      this.connectPromise = (async () => {
        await this.transport.connect();
        if (this.closed) throw new Error('The Cast connection is closed.');
        this.connected = true;
        this.send(NS_CONNECTION, RECEIVER_ID, { type: 'CONNECT', origin: {}, userAgent: USER_AGENT }, false);
        this.startHeartbeat();
      })().catch(error => {
        this.connectPromise = null;
        throw error;
      });
    }
    await this.connectPromise;
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.closed) return;
      try {
        this.send(NS_HEARTBEAT, RECEIVER_ID, { type: 'PING' }, false);
      } catch {
        this.fail(new Error('Lost the connection to the Cast device.'));
      }
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
  }

  private send(namespace: string, destinationId: string, payload: Record<string, unknown>, requestId?: number | false): void {
    if (!this.connected || this.closed) throw new Error('The Cast connection is closed.');
    const data = typeof requestId === 'number' ? { ...payload, requestId } : payload;
    this.transport.write(frameCastMessage({
      sourceId: SOURCE_ID,
      destinationId,
      namespace,
      payloadUtf8: JSON.stringify(data),
    }));
  }

  private request(
    namespace: string,
    destinationId: string,
    payload: Record<string, unknown>,
    predicate: (payload: Record<string, unknown>) => boolean,
    timeoutMs = this.timeoutMs,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const requestId = this.nextRequestId++;
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('The Cast device did not answer.'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, predicate, timer });
      try {
        this.send(namespace, destinationId, payload, requestId);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onData(chunk: Buffer): void {
    this.recv = this.recv.length ? Buffer.concat([this.recv, chunk]) : chunk;
    let parsed: ReturnType<typeof unframeCastMessages>;
    try {
      parsed = unframeCastMessages(this.recv);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('Invalid Cast message.'));
      return;
    }
    this.recv = parsed.rest;
    for (const message of parsed.messages) {
      if (message.namespace === NS_HEARTBEAT) {
        let payload: Record<string, unknown>;
        try { payload = JSON.parse(message.payloadUtf8) as Record<string, unknown>; } catch { continue; }
        if (payload.type === 'PING') {
          try { this.send(NS_HEARTBEAT, message.sourceId || RECEIVER_ID, { type: 'PONG' }, undefined); } catch { /* closing */ }
        }
        continue;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(message.payloadUtf8) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (message.namespace === NS_MEDIA && payload.type === 'MEDIA_STATUS') {
        this.applyMediaStatus(payload);
      }
      const requestId = typeof payload.requestId === 'number' ? payload.requestId : null;
      if (requestId !== null) {
        const waiting = this.pending.get(requestId);
        if (waiting && waiting.predicate(payload)) {
          clearTimeout(waiting.timer);
          this.pending.delete(requestId);
          waiting.resolve(payload);
        }
      }
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.lastError = error;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
    }
    this.pending.clear();
    try { this.transport.close(); } catch { /* ignore */ }
    this.onClosed?.();
  }

  private static appFromStatus(payload: Record<string, unknown>): AppInfo | null {
    const status = payload.status as Record<string, unknown> | undefined;
    const applications = Array.isArray(status?.applications) ? status.applications as Array<Record<string, unknown>> : [];
    const app = applications.find(item => item.appId === DEFAULT_MEDIA_RECEIVER) || applications[0];
    if (!app || typeof app.transportId !== 'string') return null;
    return {
      sessionId: typeof app.sessionId === 'string' ? app.sessionId : '',
      transportId: app.transportId,
      appId: typeof app.appId === 'string' ? app.appId : DEFAULT_MEDIA_RECEIVER,
    };
  }

  private async ensureReceiver(): Promise<AppInfo> {
    if (this.app) return this.app;
    await this.ensureConnected();
    try {
      const current = await this.request(NS_RECEIVER, RECEIVER_ID, { type: 'GET_STATUS' }, payload => payload.type === 'RECEIVER_STATUS', 4000);
      const existing = CastClient.appFromStatus(current);
      if (existing && existing.appId === DEFAULT_MEDIA_RECEIVER) {
        this.app = existing;
      }
    } catch {
      // An unsolicited status may still arrive; launch directly.
    }
    if (!this.app) {
      let launched = await this.request(
        NS_RECEIVER,
        RECEIVER_ID,
        { type: 'LAUNCH', appId: DEFAULT_MEDIA_RECEIVER },
        payload => payload.type === 'RECEIVER_STATUS' || payload.type === 'LAUNCH_ERROR',
        12_000,
      );
      if (launched.type === 'LAUNCH_ERROR' && launched.reason === 'CANCELLED') {
        launched = await this.request(
          NS_RECEIVER,
          RECEIVER_ID,
          { type: 'LAUNCH', appId: DEFAULT_MEDIA_RECEIVER },
          payload => payload.type === 'RECEIVER_STATUS' || payload.type === 'LAUNCH_ERROR',
          12_000,
        );
      }
      if (launched.type === 'LAUNCH_ERROR') {
        throw new Error(`The Cast device could not start the media receiver${launched.reason ? ` (${String(launched.reason)})` : ''}.`);
      }
      const app = CastClient.appFromStatus(launched);
      if (!app) throw new Error('The Cast device did not start the media receiver.');
      this.app = app;
    }
    if (!this.channelConnected) {
      this.channelConnected = true;
      this.send(NS_CONNECTION, this.app.transportId, { type: 'CONNECT', origin: {}, userAgent: USER_AGENT });
    }
    return this.app;
  }

  private mediaPayload(options: CastLoadOptions): Record<string, unknown> {
    const media: Record<string, unknown> = {
      contentId: options.contentId,
      streamType: 'BUFFERED',
      contentType: options.contentType,
      metadata: { metadataType: 1, title: options.title || 'AtlasMedia' },
    };
    if (options.subtitles?.url) {
      media.tracks = [{
        trackId: 1,
        type: 'TEXT',
        subtype: 'SUBTITLES',
        trackContentId: options.subtitles.url,
        trackContentType: 'text/vtt',
        language: options.subtitles.language || 'und',
        name: options.subtitles.name || 'Subtitles',
      }];
      media.textTrackStyle = {
        backgroundColor: '#00000000',
        edgeType: 'OUTLINE',
        edgeColor: '#000000FF',
      };
    }
    return media;
  }

  async load(options: CastLoadOptions): Promise<Record<string, unknown>> {
    const app = await this.ensureReceiver();
    const payload: Record<string, unknown> = {
      type: 'LOAD',
      sessionId: app.sessionId,
      media: this.mediaPayload(options),
      currentTime: Math.max(0, Number(options.position) || 0),
      autoplay: options.autoplay !== false,
      customData: {},
    };
    if (options.subtitles?.url) payload.activeTrackIds = [1];
    const response = await this.request(
      NS_MEDIA,
      app.transportId,
      payload,
      message => message.type === 'MEDIA_STATUS' || message.type === 'LOAD_FAILED',
      25_000,
    );
    if (response.type === 'LOAD_FAILED') {
      const code = response.detailedErrorCode ?? response.reason ?? 'unknown';
      throw new Error(`The Cast device could not play this video or subtitle format (${String(code)}).`);
    }
    const statuses = Array.isArray(response.status) ? response.status as Array<Record<string, unknown>> : [];
    const status = statuses[0];
    if (!status) throw new Error('The Cast device did not start playback.');
    if (typeof status.mediaSessionId === 'number') this.mediaSessionId = status.mediaSessionId;
    return status;
  }

  private applyMediaStatus(payload: Record<string, unknown>): CastMediaStatus | null {
    const statuses = Array.isArray(payload.status) ? payload.status as Array<Record<string, unknown>> : [];
    const status = statuses[0];
    if (!status) return null;
    if (typeof status.mediaSessionId === 'number') this.mediaSessionId = status.mediaSessionId;
    const parsed: CastMediaStatus = {};
    if (typeof status.mediaSessionId === 'number') parsed.mediaSessionId = status.mediaSessionId;
    if (typeof status.playerState === 'string') parsed.playerState = status.playerState;
    if (typeof status.currentTime === 'number' && Number.isFinite(status.currentTime)) parsed.currentTime = status.currentTime;
    if (typeof status.duration === 'number' && Number.isFinite(status.duration)) parsed.duration = status.duration;
    if (typeof status.playbackRate === 'number') parsed.playbackRate = status.playbackRate;
    if (typeof status.idleReason === 'string') parsed.idleReason = status.idleReason;
    return parsed;
  }

  async getStatus(): Promise<CastMediaStatus | null> {
    if (this.closed || !this.connected || !this.app) return null;
    const response = await this.request(
      NS_MEDIA,
      this.app.transportId,
      { type: 'GET_STATUS' },
      message => message.type === 'MEDIA_STATUS',
      3500,
    );
    return this.applyMediaStatus(response);
  }

  async seek(position: number): Promise<void> {
    if (this.closed) throw new Error('The Cast connection is closed.');
    const app = this.app;
    if (!app || !this.connected || this.mediaSessionId === null) throw new Error('Nothing is playing on the Cast device.');
    const payload: Record<string, unknown> = {
      type: 'SEEK',
      sessionId: app.sessionId,
      mediaSessionId: this.mediaSessionId,
      currentTime: Math.max(0, Number(position) || 0),
      resumeState: 'PLAYBACK_START',
    };
    const response = await this.request(
      NS_MEDIA,
      app.transportId,
      payload,
      message => message.type === 'MEDIA_STATUS' || message.type === 'INVALID_REQUEST',
      6000,
    );
    if (response.type === 'INVALID_REQUEST') throw new Error('The Cast device refused the seek.');
    this.applyMediaStatus(response);
  }

  private async playbackCommand(type: 'PLAY' | 'PAUSE'): Promise<CastMediaStatus | null> {
    if (this.closed) throw new Error('The Cast connection is closed.');
    const app = this.app;
    if (!app || !this.connected || this.mediaSessionId === null) throw new Error('Nothing is playing on the Cast device.');
    const response = await this.request(
      NS_MEDIA,
      app.transportId,
      { type, sessionId: app.sessionId, mediaSessionId: this.mediaSessionId },
      message => message.type === 'MEDIA_STATUS' || message.type === 'INVALID_REQUEST',
      6000,
    );
    if (response.type === 'INVALID_REQUEST') throw new Error('The Cast device refused the playback command.');
    return this.applyMediaStatus(response);
  }

  async play(): Promise<CastMediaStatus | null> {
    return this.playbackCommand('PLAY');
  }

  async pause(): Promise<CastMediaStatus | null> {
    return this.playbackCommand('PAUSE');
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    const app = this.app;
    if (!app || !this.connected) return;
    const payload: Record<string, unknown> = { type: 'STOP', sessionId: app.sessionId };
    if (this.mediaSessionId !== null) payload.mediaSessionId = this.mediaSessionId;
    try {
      await this.request(NS_MEDIA, app.transportId, payload, message => message.type === 'MEDIA_STATUS', 2500);
    } catch {
      // Stopping is best effort; the socket is closed right after.
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(this.lastError ?? new Error('The Cast connection is closed.'));
    }
    this.pending.clear();
    try { this.transport.close(); } catch { /* ignore */ }
  }

  get deviceInfo(): CastDevice {
    return this.device;
  }
}
