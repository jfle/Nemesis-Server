import type { Operations } from './operations.js';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthContext } from '../types.js';
import { logEvent } from '../logs/index.js';

type Player = { socket: WebSocket; session: string; name: string; state?: string; lastError?: string };
type Authenticate = (token: string) => Promise<AuthContext>;
const address = /^\/api\/player\/control\/(nemesis_[0-9a-f]{16})$/;

// The app and Core share a private filesystem. The owner console can request maintenance only.
// Paired Android clients on the home listener can only publish their own state and replies.
export type CastBridge = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;

export function attachControl(http: Server, path: string | undefined, authenticate: Authenticate, operations?: Operations, stateTimeout = 50000, cast?: CastBridge) {
  const players = new Map<string, Player>();
  const listeners = new Map<Socket, string>();
  const ws = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false });
  function emit(id: string, line: string) {
    for (const [peer, target] of listeners) {
      if (target !== id) continue;
      if (peer.writableLength > 1024 * 1024) peer.destroy();
      else peer.write(line + '\n');
    }
  }
  const offline = '{"event":"offline"}';
  const local = createServer(peer => {
    peer.on('error', () => peer.destroy());
    peer.on('close', () => listeners.delete(peer));
    peer.setEncoding('utf8');
    let pending = '';
    peer.on('data', chunk => {
      pending += chunk;
      if (pending.length > 65536) return peer.destroy();
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        try {
          const message = JSON.parse(line);
          const castRequest: Record<string, unknown> | null = message.cast === 'string' ? { command: message.cast }
            : message.cast && typeof message.cast === 'object' && !Array.isArray(message.cast) ? message.cast as Record<string, unknown>
            : null;
          if (castRequest) {
            if (!cast) {
              peer.end(JSON.stringify({ error: 'Casting is unavailable on this server.' }) + '\n');
              return;
            }
            const playerId = typeof castRequest.player === 'string' ? castRequest.player : '';
            const playerSession = players.get(playerId)?.session;
            peer.removeAllListeners('data');
            Promise.resolve(cast({ ...castRequest, ...(playerSession ? { authSessionId: playerSession } : {}) }))
              .then(result => { if (!peer.destroyed) peer.end(JSON.stringify(result) + '\n'); })
              .catch(error => {
                if (!peer.destroyed) peer.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Cast request failed.' }) + '\n');
              });
            return;
          }
          const target = listeners.get(peer);
          if (!target) {
            if (message.list === true) {
              peer.end(JSON.stringify(Object.fromEntries([...players].map(([id,p])=>[id,p.name]))) + '\n');
              return;
            }
            if (typeof message.player !== 'string' || !/^nemesis_[0-9a-f]{16}$/.test(message.player)) return peer.destroy();
            listeners.set(peer, message.player);
            peer.write((players.get(message.player)?.state ?? offline) + '\n');
          } else {
            const player = players.get(target);
            if (!player || player.socket.readyState !== WebSocket.OPEN) {
              peer.write(offline + '\n');
            } else if (line.length <= 4096 && typeof message.command === 'string') {
              player.socket.send(line);
            }
          }
        } catch { peer.destroy(); return; }
      }
    });
  });
  local.on('error', error => console.error('Local player bridge:', error.message));
  if (path && process.platform !== 'win32' && lstatSync(path,{throwIfNoEntry:false})?.isSocket()) unlinkSync(path);
  if (path) local.listen(path, () => { if (process.platform !== 'win32') chmodSync(path, 0o600); });
  http.on('upgrade', async (req, stream, head) => {
    const id = address.exec(req.url || '')?.[1];
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!id || !token || req.headers.origin) return stream.destroy();
    stream.on('error', () => stream.destroy());
    try {
      const auth = await authenticate(token);
      const old = players.get(id);
      if (old && old.session !== auth.sessionId) return stream.destroy();
      ws.handleUpgrade(req, stream, head, socket => {
        old?.socket.terminate();
        const player: Player = {socket, session:auth.sessionId, name:id};
        players.set(id,player);
        logEvent('player', 'info', 'Player connected', {player:id}, `player:${id}`);
        let deadline = setTimeout(() => socket.terminate(), stateTimeout);
        let alive = true;
        socket.on('pong', () => {alive = true});
        const heartbeat = setInterval(() => {
          if (!alive || Date.now() >= Date.parse(auth.expiresAt)) return socket.terminate();
          alive = false;
          socket.ping();
          void authenticate(token).catch(() => socket.terminate());
        }, 30000);
        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
          clearInterval(heartbeat);
          clearTimeout(deadline);
          if (players.get(id) === player) {
            players.delete(id);
            logEvent('player', 'info', 'Player disconnected', {player:id, name:player.name}, `player:${id}`);
            operations?.offline(player.session);
            emit(id,offline);
          }
        });
        socket.on('message', data => {
          if (players.get(id) !== player) return;
          try {
            const message = JSON.parse(data.toString());
            if (message.event === 'state') {
              if (typeof message.name === 'string') player.name = message.name.slice(0,120);
              deadline.refresh();
              const ops = message.operations && typeof message.operations === 'object' ? message.operations as Record<string, unknown> : null;
              const errorText = ops && typeof ops.error === 'string' ? ops.error.trim() : '';
              if (errorText && errorText !== player.lastError) {
                logEvent('player', 'warn', `Player reported error: ${errorText}`, {
                  player: id, name: player.name, playback: typeof message.playback === 'string' ? message.playback : '',
                }, `player:${player.name || id}`);
              }
              player.lastError = errorText;
              operations?.report(player.session, message, line => socket.send(line), id);
              player.state = JSON.stringify(message);
              emit(id,player.state!);
            } else if (message.event === 'browse') emit(id,JSON.stringify(message));
          } catch { socket.close(1007); }
        });
      });
    } catch { stream.destroy(); }
  });
  return () => {
    for (const peer of listeners.keys()) peer.destroy();
    for (const player of players.values()) player.socket.terminate();
    if (path) local.close();
    ws.close();
  };
}
