import { connect as tlsConnect, type TLSSocket } from 'node:tls';

/** Small transport boundary so Cast sessions can be unit tested without a real device. */
export interface CastTransport {
  connect(): Promise<void>;
  write(data: Buffer): void;
  close(): void;
  onData(listener: (chunk: Buffer) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (error: Error) => void): void;
}

/** TLS Cast v2 channel to a device's port 8009 (self-signed certificate). */
export class TlsCastTransport implements CastTransport {
  private socket: TLSSocket | null = null;
  private dataListeners: Array<(chunk: Buffer) => void> = [];
  private closeListeners: Array<() => void> = [];
  private errorListeners: Array<(error: Error) => void> = [];
  private closed = false;

  constructor(private readonly host: string, private readonly port = 8009, private readonly timeoutMs = 8000) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = tlsConnect({
        host: this.host,
        port: this.port,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
      });
      this.socket = socket;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new Error('Timed out connecting to the Cast device.'));
      }, this.timeoutMs);
      timer.unref?.();
      socket.once('secureConnect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      socket.on('data', (chunk: Buffer) => {
        for (const listener of this.dataListeners) listener(chunk);
      });
      socket.on('error', (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
          return;
        }
        for (const listener of this.errorListeners) listener(error);
      });
      socket.on('close', () => {
        if (this.closed) return;
        this.closed = true;
        for (const listener of this.closeListeners) listener();
      });
    });
  }

  write(data: Buffer): void {
    if (!this.socket || this.socket.destroyed) throw new Error('Cast connection is closed.');
    this.socket.write(data);
  }

  close(): void {
    this.closed = true;
    try { this.socket?.end(); } catch { /* already closed */ }
    try { this.socket?.destroy(); } catch { /* already closed */ }
  }

  onData(listener: (chunk: Buffer) => void): void {
    this.dataListeners.push(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }
}
