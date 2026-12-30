import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { decodeCastMessage, encodeCastMessage, frameCastMessage, unframeCastMessages, type CastMessage } from '../src/cast/protocol.js';
import { castLanguage, castLanguageName, normalizeCues, toWebVtt } from '../src/cast/vtt.js';
import { devicesFromRecords, parseDnsResponse } from '../src/cast/mdns.js';
import { CastDiscovery, parseConfiguredDevices, subnetHosts, type CastDevice } from '../src/cast/discovery.js';
import { CastClient, type CastClientLike, type CastLoadOptions, type CastMediaStatus } from '../src/cast/client.js';
import type { CastTransport } from '../src/cast/transport.js';
import { CastError, CastManager } from '../src/cast/manager.js';
import { registerCastRoutes } from '../src/entries/cast.js';
import { attachControl } from '../src/homeassistant/control.js';
import { createTestContext, seedAccount } from './helpers.js';
import { renderApp } from '../src/web/app.js';
import { renderConsole } from '../src/web/console.js';
import { WebSocket } from 'ws';
import type { AuthContext } from '../src/types.js';

class FakeTransport implements CastTransport {
  sent: CastMessage[] = [];
  private dataListeners: Array<(chunk: Buffer) => void> = [];
  private closeListeners: Array<() => void> = [];
  private errorListeners: Array<(error: Error) => void> = [];
  connected = false;
  closed = false;
  responder?: (message: CastMessage, reply: (payload: Record<string, unknown>) => void) => void;

  connect(): Promise<void> {
    this.connected = true;
    return Promise.resolve();
  }
  write(data: Buffer): void {
    const { messages } = unframeCastMessages(data);
    for (const message of messages) {
      this.sent.push(message);
      const payload = JSON.parse(message.payloadUtf8) as Record<string, unknown>;
      this.responder?.(message, reply => {
        queueMicrotask(() => this.emit({
          sourceId: message.destinationId,
          destinationId: message.sourceId,
          namespace: message.namespace,
          payloadUtf8: JSON.stringify(reply),
        }));
      });
      if (message.namespace.endsWith('tp.heartbeat') && payload.type === 'PING') {
        // Answer server heartbeats so tests do not accumulate work.
        queueMicrotask(() => this.emit({
          sourceId: message.destinationId,
          destinationId: message.sourceId,
          namespace: message.namespace,
          payloadUtf8: JSON.stringify({ type: 'PONG' }),
        }));
      }
    }
  }
  private emit(message: CastMessage): void {
    if (this.closed) return;
    const chunk = frameCastMessage(message);
    for (const listener of this.dataListeners) listener(chunk);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closeListeners) listener();
  }
  onData(listener: (chunk: Buffer) => void): void { this.dataListeners.push(listener); }
  onClose(listener: () => void): void { this.closeListeners.push(listener); }
  onError(listener: (error: Error) => void): void { this.errorListeners.push(listener); }
}

function standardResponder(seenMedia: Record<string, unknown>[] = []) {
  let currentTime = 42;
  return (message: CastMessage, reply: (payload: Record<string, unknown>) => void) => {
    const payload = JSON.parse(message.payloadUtf8) as Record<string, unknown>;
    const requestId = payload.requestId;
    if (message.namespace === 'urn:x-cast:com.google.cast.receiver') {
      if (payload.type === 'GET_STATUS') {
        reply({ type: 'RECEIVER_STATUS', requestId, status: { applications: [] } });
      } else if (payload.type === 'LAUNCH') {
        reply({
          type: 'RECEIVER_STATUS', requestId,
          status: { applications: [{ appId: 'CC1AD845', sessionId: 'app-session', transportId: 'web-7', namespaces: [] }] },
        });
      }
    } else if (message.namespace === 'urn:x-cast:com.google.cast.media') {
      if (payload.type === 'LOAD') {
        seenMedia.push(payload);
        reply({ type: 'MEDIA_STATUS', requestId, status: [{ mediaSessionId: 9, playerState: 'BUFFERING', currentTime: payload.currentTime ?? 0 }] });
      } else if (payload.type === 'GET_STATUS') {
        reply({ type: 'MEDIA_STATUS', requestId, status: [{ mediaSessionId: 9, playerState: 'PLAYING', currentTime }] });
      } else if (payload.type === 'SEEK') {
        currentTime = Number(payload.currentTime) || 0;
        reply({ type: 'MEDIA_STATUS', requestId, status: [{ mediaSessionId: 9, playerState: 'PLAYING', currentTime }] });
      } else if (payload.type === 'PLAY' || payload.type === 'PAUSE') {
        reply({
          type: 'MEDIA_STATUS', requestId,
          status: [{ mediaSessionId: 9, playerState: payload.type === 'PAUSE' ? 'PAUSED' : 'PLAYING', currentTime }],
        });
      } else if (payload.type === 'STOP') {
        reply({ type: 'MEDIA_STATUS', requestId, status: [] });
      }
    }
  };
}

test('browser players call cast routes without duplicating the /api prefix', () => {
  for (const html of [renderApp(), renderConsole({ devLogin: false })]) {
    assert.equal(html.includes("api('/api/"), false);
    assert.equal(html.includes("apiUrl('/api/"), false);
    assert.ok(html.includes("api('/cast/devices'"));
    assert.ok(html.includes("api('/cast/start'"));
    assert.ok(html.includes("api('/cast/subtitles'"));
    assert.ok(html.includes("api('/cast/skip'"));
    assert.ok(html.includes("api('/cast/seek'"));
    assert.ok(html.includes("api('/cast/stop'"));
    assert.ok(html.includes("api('/cast/'+(playing?'pause':'play')"));
    assert.ok(html.includes("api('/cast/status?sessionId='"));
    assert.ok(html.includes("apiUrl('/cast/stop'"));
    assert.ok(html.includes('cast-remote-shell'));
  }
});

test('web player is rebranded as AtlasMedia with its own logo and glass overlays', () => {
  const html = renderApp();
  assert.match(html, /<title>AtlasMedia<\/title>/);
  assert.ok(html.includes('data:image/png;base64,'));
  assert.ok(html.includes('class="eyebrow"') || html.includes("el('div',{class:'eyebrow'"));
  assert.ok(html.includes('.cast-remote-backdrop') === false); // remote uses its own glass class
  assert.ok(html.includes('.modal-backdrop{') && html.includes('backdrop-filter:blur(22px)'));
  assert.ok(html.includes('.cast-remote-shell{') && html.includes('backdrop-filter:blur(24px)'));
  assert.ok(html.includes("[['home','Home'],['discover','Discover'],['search','Search'],['library','Library'],['history','History']]"));
  assert.ok(html.includes("href:PREFIX+'/console'"));
  assert.ok(html.includes("text:'System'"));
  assert.ok(html.includes('function viewDiscover('));
  // render() calls .catch on every view, so each one must be async.
  for (const view of ['Home', 'Discover', 'Search', 'Library', 'History']) assert.ok(html.includes(`async function view${view}(root){`), view);
  assert.ok(html.includes("var VIEWS=['home','discover','search','library','history'];"));
  assert.ok(html.includes("api('/metadata/search?query='"));
  // The episode list belongs inside the modal content, not in openModal's options argument.
  assert.match(html, /'Choose an episode to play and cast'\),\s*el\('div',\{class:'modal-body'\},body\)\),\{dismissible:true\}\);/);
  // Browser buffering pauses while the TV uses the same transcoder.
  assert.ok(html.includes('engine?.stopLoad?.();') && html.includes('maxBufferLength:60'));
  // Back closes only the player, an episode returns to its list, and Continue watching reloads once progress is saved.
  assert.ok(html.includes("window.history.pushState({player:true},'')") && html.includes("window.addEventListener('popstate',back)"));
  assert.ok(html.includes('openSeriesPicker(item,{season:season,episode:episode,saved:saved})'));
  assert.ok(html.includes("window.addEventListener('atlasmedia:played',function(){refreshContinue()})"));
  assert.ok(html.includes('async function viewHistory('));
  assert.ok(html.includes("AtlasMedia · Library"));
  assert.ok(html.includes("Vista") === false);
  assert.ok(html.includes("⚡ Instant only"));
  // Discover catalog grouping must dedupe the base (empty) group.
  assert.ok(html.includes("var groups=[];\n      defs.forEach(function(d){var g=d.group||'';if(groups.indexOf(g)<0)groups.push(g)});"));
  assert.ok(html.includes("class:'catalog-group'"));
  // Discover carries the Android player's local filters and best-match ranking.
  assert.ok(html.includes('function discoverPasses(item,key,value)'));
  assert.ok(html.includes('async function viewDiscover(root){'));
  assert.ok(html.includes("DISCOVER.seasons='';DISCOVER.completion='';DISCOVER.time='';"));
  assert.ok(html.includes("[['match','Best match'],['popular','Popular'],['rating','Highest rated'],['newest','Newest'],['oldest','Oldest']]"));
  assert.ok(html.includes("title:'Mood'") && html.includes("'Episode length'"));
  assert.ok(html.includes("'Hide watched'") && html.includes("'More filters'"));
  assert.ok(html.includes('Titles left out for missing data: '));
  assert.ok(html.includes('Finish a movie or episode to get best matches. Showing catalog order.'));
  // The subtitle chooser says plainly when nothing came from online sources.
  assert.ok(html.includes('No online subtitles were found for this title. You can translate the subtitles built into the video below.'));
  assert.ok(html.includes('No online or built-in text subtitles were found for this title.'));
  assert.ok(html.includes('No subtitles found. Open Choose subtitles below to pick or translate subtitles.'));
});

test('Cast protobuf and framing round-trip', () => {
  const message = { sourceId: 'sender-0', destinationId: 'receiver-0', namespace: 'urn:x-cast:com.google.cast.receiver', payloadUtf8: '{"type":"GET_STATUS","requestId":1}' };
  const encoded = encodeCastMessage(message);
  assert.deepEqual(decodeCastMessage(encoded), message);
  const framed = frameCastMessage(message);
  assert.equal(framed.readUInt32BE(0), encoded.length);
  const partial = Buffer.concat([framed, framed.subarray(0, 3)]);
  const first = unframeCastMessages(partial);
  assert.equal(first.messages.length, 1);
  assert.deepEqual(first.messages[0], message);
  assert.equal(first.rest.length, 3);
  const rest = unframeCastMessages(Buffer.concat([first.rest, framed.subarray(3)]));
  assert.equal(rest.messages.length, 1);
  assert.equal(rest.rest.length, 0);
});

test('WebVTT conversion escapes text, normalizes cues and language codes', () => {
  const cues = normalizeCues([
    { start: -1, end: 2.5, text: 'Hello <b>world</b> & friends' },
    { start: 4, end: 4, text: 'ignored' },
    { start: 5, end: 6.25, text: '' },
    { start: 3600, end: 3601.001, text: 'later\nline' },
    'garbage',
  ]);
  assert.equal(cues.length, 2);
  const vtt = toWebVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.ok(vtt.includes('00:00:00.000 --> 00:00:02.500\nHello &lt;b&gt;world&lt;/b&gt; &amp; friends'));
  assert.ok(vtt.includes('01:00:00.000 --> 01:00:01.001\nlater\nline'));
  assert.equal(toWebVtt([]), 'WEBVTT\n\n');
  assert.equal(castLanguage('ell'), 'el');
  assert.equal(castLanguage('eng'), 'en');
  assert.equal(castLanguage('xx'), 'xx');
  assert.equal(castLanguage(''), 'und');
  assert.equal(castLanguageName('ell'), 'Greek');
  assert.equal(castLanguageName('eng'), 'English');
  assert.equal(castLanguageName(''), 'Subtitles');
});

test('mDNS reply parser discovers Google Cast devices with compressed names', () => {
  const service = '_googlecast._tcp.local';
  const instance = 'Living-Room-123._googlecast._tcp.local';
  const host = 'living-room.local';
  const encodeName = (name: string) => Buffer.concat([
    ...name.split('.').map(label => {
      const bytes = Buffer.from(label, 'utf8');
      return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    }),
    Buffer.from([0]),
  ]);
  const question = Buffer.concat([encodeName(service), Buffer.from([0, 12, 0, 1])]);
  const records: Buffer[] = [];
  const pointerTo = (offset: number) => Buffer.from([0xc0 | (offset >> 8), offset & 0xff]);
  const serviceOffset = 12;
  const instanceOffset = 12 + question.length + 2 + 10; // PTR record header is name pointer (2) + type/class/ttl/rdlen (10) + rdata
  // PTR: _googlecast._tcp.local -> instance (expanded name in rdata)
  {
    const rdata = encodeName(instance);
    const head = Buffer.alloc(10);
    head.writeUInt16BE(12, 0); head.writeUInt16BE(1, 2); head.writeUInt32BE(120, 4); head.writeUInt16BE(rdata.length, 8);
    records.push(pointerTo(serviceOffset), head, rdata);
  }
  // SRV: pointer to instance name; target host name
  {
    const target = encodeName(host);
    const fixed = Buffer.alloc(6);
    fixed.writeUInt16BE(8009, 4);
    const rdata = Buffer.concat([fixed, target]);
    const head = Buffer.alloc(10);
    head.writeUInt16BE(33, 0); head.writeUInt16BE(0x8001, 2); head.writeUInt32BE(120, 4); head.writeUInt16BE(rdata.length, 8);
    records.push(pointerTo(instanceOffset), head, rdata);
  }
  // TXT: pointer to instance name
  {
    const strings = ['id=abcdef0123456789', 'fn=Living Room TV', 'md=Chromecast'].map(text => {
      const bytes = Buffer.from(text, 'utf8');
      return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    });
    const rdata = Buffer.concat(strings);
    const head = Buffer.alloc(10);
    head.writeUInt16BE(16, 0); head.writeUInt16BE(0x8001, 2); head.writeUInt32BE(120, 4); head.writeUInt16BE(rdata.length, 8);
    records.push(pointerTo(instanceOffset), head, rdata);
  }
  // A: pointer to host name in SRV rdata? Re-encode host name for simplicity.
  {
    const rdata = Buffer.from([192, 168, 1, 50]);
    const head = Buffer.alloc(10);
    head.writeUInt16BE(1, 0); head.writeUInt16BE(0x8001, 2); head.writeUInt32BE(120, 4); head.writeUInt16BE(4, 8);
    records.push(encodeName(host), head, rdata);
  }
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  const packet = Buffer.concat([header, question, ...records]);
  const parsed = parseDnsResponse(packet);
  const devices = devicesFromRecords(parsed);
  assert.equal(devices.length, 1);
  assert.deepEqual(devices[0], {
    id: 'abcdef0123456789', name: 'Living Room TV', model: 'Chromecast', host: '192.168.1.50', port: 8009,
  });
});

test('discovery merges mDNS, manual devices and caches results', async () => {
  const calls: string[] = [];
  let mdnsCalls = 0;
  const mdnsDevice = { id: 'mdns-1', name: 'Kitchen Speaker', model: 'Google Nest Mini', host: '10.0.0.20', port: 8009 };
  const discovery = new CastDiscovery({
    NEMESIS_LAN_IP: '10.0.0.5',
    NEMESIS_CAST_DEVICES: '10.0.0.30:8009',
  }, {
    scanSubnet: false,
    mdns: async () => { mdnsCalls++; return [mdnsDevice]; },
    probe: async (ip, port) => {
      calls.push(`${ip}:${port}`);
      return { id: 'manual-2', name: 'Eureka Name', model: 'Chromecast Ultra', host: ip, port: 8009 };
    },
    now: () => 1000,
    cacheMs: 10000,
  });
  const first = await discovery.list();
  assert.equal(mdnsCalls, 1);
  assert.equal(first.length, 2);
  assert.deepEqual(first.map(d => d.name), ['Eureka Name', 'Kitchen Speaker']);
  assert.deepEqual((await discovery.list()).length, 2);
  assert.equal(mdnsCalls, 1);
  await discovery.list(true);
  assert.equal(mdnsCalls, 2);
  assert.deepEqual(parseConfiguredDevices('A=192.168.1.2, bad, 192.168.1.3:8009'), [
    { name: 'A', host: '192.168.1.2', port: 8009 },
    { host: '192.168.1.3', port: 8009 },
  ]);
  assert.equal(subnetHosts('192.168.1.10').length, 253);
  assert.ok(!subnetHosts('192.168.1.10').includes('192.168.1.10'));
});

test('CastClient launches the Default Media Receiver and loads HLS with a WebVTT track', async () => {
  const transport = new FakeTransport();
  const seen: Record<string, unknown>[] = [];
  transport.responder = standardResponder(seen);
  const device: CastDevice = { id: 'd1', name: 'Living Room', model: 'Chromecast', host: '10.0.0.20', port: 8009 };
  const client = new CastClient(device, { transport, timeoutMs: 3000, heartbeatMs: 60_000 });
  const status = await client.load({
    contentId: 'http://10.0.0.5:8787/api/web/media/ticket/index.m3u8',
    contentType: 'application/vnd.apple.mpegurl',
    title: 'Movie',
    position: 12,
    subtitles: { url: 'http://10.0.0.5:8787/api/cast/subtitles/abc.vtt', language: 'el', name: 'Greek' },
  });
  assert.equal(status.mediaSessionId, 9);
  const namespaces = transport.sent.map(m => m.namespace);
  assert.equal(transport.sent[0]!.namespace, 'urn:x-cast:com.google.cast.tp.connection');
  assert.ok(namespaces.includes('urn:x-cast:com.google.cast.receiver'));
  assert.ok(namespaces.includes('urn:x-cast:com.google.cast.media'));
  const load = seen[0]!;
  assert.equal(load.type, 'LOAD');
  assert.equal(load.sessionId, 'app-session');
  assert.equal(load.currentTime, 12);
  assert.deepEqual(load.activeTrackIds, [1]);
  const media = load.media as Record<string, any>;
  assert.equal(media.contentId, 'http://10.0.0.5:8787/api/web/media/ticket/index.m3u8');
  assert.equal(media.contentType, 'application/vnd.apple.mpegurl');
  assert.equal(media.streamType, 'BUFFERED');
  assert.equal(media.metadata.title, 'Movie');
  assert.equal(media.tracks[0].type, 'TEXT');
  assert.equal(media.tracks[0].subtype, 'SUBTITLES');
  assert.equal(media.tracks[0].trackContentId, 'http://10.0.0.5:8787/api/cast/subtitles/abc.vtt');
  assert.equal(media.tracks[0].trackContentType, 'text/vtt');
  assert.equal(media.tracks[0].language, 'el');
  assert.equal(media.tracks[0].name, 'Greek');
  const statusBefore = await client.getStatus();
  assert.equal(statusBefore?.playerState, 'PLAYING');
  assert.equal(statusBefore?.currentTime, 42);
  await client.seek(60);
  const seekMessage = transport.sent.find(m => m.namespace.endsWith('.media') && JSON.parse(m.payloadUtf8).type === 'SEEK');
  assert.ok(seekMessage);
  const seekPayload = JSON.parse(seekMessage!.payloadUtf8);
  assert.equal(seekPayload.mediaSessionId, 9);
  assert.equal(seekPayload.sessionId, 'app-session');
  assert.equal(seekPayload.currentTime, 60);
  assert.equal((await client.getStatus())?.currentTime, 60);
  const paused = await client.pause();
  assert.equal(paused?.playerState, 'PAUSED');
  const resumed = await client.play();
  assert.equal(resumed?.playerState, 'PLAYING');
  const pauseMessage = transport.sent.find(m => m.namespace.endsWith('.media') && JSON.parse(m.payloadUtf8).type === 'PAUSE');
  assert.ok(pauseMessage);
  assert.equal(JSON.parse(pauseMessage!.payloadUtf8).sessionId, 'app-session');
  assert.equal(JSON.parse(pauseMessage!.payloadUtf8).mediaSessionId, 9);
  await client.stop();
  const stop = transport.sent.find(m => m.namespace.endsWith('.media') && JSON.parse(m.payloadUtf8).type === 'STOP');
  assert.ok(stop);
  const stopPayload = JSON.parse(stop!.payloadUtf8);
  assert.equal(stopPayload.mediaSessionId, 9);
  assert.equal(stopPayload.sessionId, 'app-session');
  client.close();
  assert.equal(transport.closed, true);
});

class FakeCastClient implements CastClientLike {
  onClosed?: () => void;
  loaded: CastLoadOptions | null = null;
  loads: CastLoadOptions[] = [];
  status: CastMediaStatus | null = { mediaSessionId: 1, playerState: 'PAUSED', currentTime: 0 };
  seeks: number[] = [];
  plays = 0;
  pauses = 0;
  stopped = 0;
  closed = false;
  failWith?: Error;
  async load(options: CastLoadOptions): Promise<Record<string, unknown>> {
    this.loaded = options;
    this.loads.push(options);
    if (this.failWith) throw this.failWith;
    return { mediaSessionId: 1 };
  }
  async getStatus(): Promise<CastMediaStatus | null> { return this.status ? { ...this.status } : null; }
  async seek(position: number): Promise<void> {
    this.seeks.push(position);
    if (this.status) this.status = { ...this.status, currentTime: position };
  }
  async play(): Promise<CastMediaStatus | null> {
    this.plays++;
    if (this.status) this.status = { ...this.status, playerState: 'PLAYING' };
    return this.status ? { ...this.status } : null;
  }
  async pause(): Promise<CastMediaStatus | null> {
    this.pauses++;
    if (this.status) this.status = { ...this.status, playerState: 'PAUSED' };
    return this.status ? { ...this.status } : null;
  }
  async stop(): Promise<void> { this.stopped++; }
  close(): void { this.closed = true; }
}

function managerFixture(extra: { castable?: () => Promise<boolean> } = {}) {
  const clients: FakeCastClient[] = [];
  const device: CastDevice = { id: 'd1', name: 'Living Room', model: 'Chromecast', host: '10.0.0.20', port: 8009 };
  const closedTickets: string[] = [];
  let prepared: { ticket: string; cues: Array<{ start: number; end: number; text: string }>; lang?: string; title?: string; markers?: Array<{ kind: string; start: number; end: number }> } | null = null;
  const tokens = ['a', 'b', 'c', 'd', 'e', 'f'].map(ch => ch.repeat(48));
  let tokenIndex = 0;
  const manager = new CastManager({
    discovery: {
      list: async () => [device],
      find: async selector => {
        if (!selector) return device;
        const needle = selector.toLowerCase();
        return needle === device.id || needle === device.host || needle.includes('living') ? device : undefined;
      },
    },
    baseUrl: () => 'http://10.0.0.5:8787',
    entryExists: ticket => ticket === 'ticket-1',
    closeEntry: ticket => { closedTickets.push(ticket); },
    prepareMedia: async (_profileId, input) => {
      if (!prepared) throw new Error('nothing prepared');
      return { ...prepared, ...(input.title ? { title: input.title } : {}) };
    },
    clientFactory: () => {
      const client = new FakeCastClient();
      clients.push(client);
      return client;
    },
    now: () => new Date('2026-12-17T10:00:00Z'),
    token: () => tokens[tokenIndex++] ?? 'f'.repeat(48),
    pollMs: 5,
    ...extra,
  });
  return {
    manager, clients, closedTickets,
    setPrepared(value: typeof prepared) { prepared = value; },
  };
}

test('CastManager casts a browser ticket with subtitles, updates and stops it', async () => {
  const { manager, clients, closedTickets } = managerFixture();
  const session = await manager.startFromPlayer('profile-1', {
    device: 'living', ticket: 'ticket-1', title: 'Movie', position: 30, lang: 'ell',
    cues: [{ start: 1, end: 2, text: 'Γεια' }],
  });
  assert.equal(session.subtitle, true);
  assert.equal(session.title, 'Movie');
  assert.equal(session.device.name, 'Living Room');
  assert.equal(clients.length, 1);
  const loaded = clients[0]!.loaded!;
  assert.equal(loaded.contentId, 'http://10.0.0.5:8787/api/web/media/ticket-1/index.m3u8');
  assert.equal(loaded.contentType, 'application/x-mpegURL');
  assert.equal(loaded.position, 30);
  assert.equal(loaded.subtitles?.url, `http://10.0.0.5:8787/api/cast/subtitles/${'a'.repeat(48)}.vtt`);
  assert.equal(loaded.subtitles?.language, 'el');
  assert.equal(loaded.subtitles?.name, 'Greek');
  const token = 'a'.repeat(48);
  assert.match(manager.subtitleDocument(token) ?? '', /WEBVTT[\s\S]*00:00:01\.000 --> 00:00:02\.000\nΓεια/);
  assert.deepEqual(await manager.updateSubtitles('profile-1', session.id, [{ start: 3, end: 4, text: 'Updated' }]), { updated: true, reloaded: false });
  assert.match(manager.subtitleDocument(token) ?? '', /Updated/);
  await assert.rejects(() => manager.updateSubtitles('other', session.id, []), CastError);
  assert.equal(manager.list('profile-1').length, 1);
  assert.equal(manager.list('other').length, 0);
  await manager.stop('profile-1', session.id);
  assert.equal(clients[0]!.stopped, 1);
  assert.equal(clients[0]!.closed, true);
  assert.equal(manager.subtitleDocument(token), null);
  assert.equal(manager.list('profile-1').length, 0);
  assert.deepEqual(closedTickets, []); // browser owns its ticket
  manager.shutdown();
});

test('CastManager refuses an open stream above the cast limit', async () => {
  const { manager, clients } = managerFixture({ castable: async () => false });
  await assert.rejects(() => manager.startFromPlayer('profile-1', { device: 'living', ticket: 'ticket-1' }), /limited to streams up to 1080p/);
  assert.equal(clients.length, 0);
  manager.shutdown();
});

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('timed out waiting for condition');
}

test('CastManager auto-skips markers on the Cast device and supports manual skip/seek', async t => {
  const fixture = managerFixture();
  t.after(() => fixture.manager.shutdown());
  const session = await fixture.manager.startFromPlayer('profile-1', {
    device: 'd1', ticket: 'ticket-1', title: 'Show', cues: [{ start: 0, end: 1, text: 'Line' }],
    markers: [{ kind: 'intro', start: 0, end: 60 }], mode: 'auto',
  });
  assert.equal(session.skipMode, 'auto');
  const client = fixture.clients[0]!;
  client.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 12 };
  await waitFor(() => client.seeks.length > 0);
  assert.deepEqual(client.seeks, [60]);
  const view = fixture.manager.list('profile-1')[0]!;
  assert.equal(view.lastSkip?.kind, 'intro');
  assert.equal(view.lastSkip?.from, 12);
  assert.equal(view.lastSkip?.to, 60);
  assert.equal(view.position, 60);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(client.seeks, [60]); // only skipped once

  client.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 100 };
  const manual = await fixture.manager.skip('profile-1', session.id);
  assert.deepEqual(manual, { skipped: true, from: 100, to: 190 });
  assert.deepEqual(client.seeks, [60, 190]);
  await fixture.manager.seek('profile-1', session.id, 10);
  assert.deepEqual(client.seeks, [60, 190, 10]);
  assert.equal(fixture.manager.list('profile-1')[0]!.position, 10);
});

test('CastManager only auto-skips when the skip mode is auto', async t => {
  const fixture = managerFixture();
  t.after(() => fixture.manager.shutdown());
  const session = await fixture.manager.startFromPlayer('profile-1', {
    device: 'd1', ticket: 'ticket-1', title: 'Show', cues: [{ start: 0, end: 1, text: 'Line' }],
    markers: [{ kind: 'intro', start: 0, end: 60 }], mode: 'button',
  });
  assert.equal(session.skipMode, 'button');
  const client = fixture.clients[0]!;
  client.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 12 };
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(client.seeks, []);
  const part = await fixture.manager.skip('profile-1', session.id);
  assert.deepEqual(part, { skipped: true, kind: 'intro', from: 12, to: 60 });
});

test('CastManager reloads Cast media at the current position when subtitles need resync', async t => {
  const fixture = managerFixture();
  t.after(() => fixture.manager.shutdown());
  const session = await fixture.manager.startFromPlayer('profile-1', {
    device: 'd1', ticket: 'ticket-1', title: 'Movie', lang: 'ell', cues: [{ start: 0, end: 1, text: 'Old' }],
  });
  const client = fixture.clients[0]!;
  const firstLoad = client.loads[0]!;
  assert.ok(firstLoad.subtitles?.url.includes('a'.repeat(48)));
  client.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 120 };
  const result = await fixture.manager.updateSubtitles('profile-1', session.id, [{ start: 1, end: 2, text: 'Shifted' }], { reload: true });
  assert.deepEqual(result, { updated: true, reloaded: true });
  assert.equal(client.loads.length, 2);
  const secondLoad = client.loads[1]!;
  assert.equal(secondLoad.contentId, firstLoad.contentId);
  assert.equal(secondLoad.position, 120);
  assert.notEqual(secondLoad.subtitles?.url, firstLoad.subtitles?.url);
  assert.ok(secondLoad.subtitles?.url.includes('b'.repeat(48)));
  assert.equal(fixture.manager.subtitleDocument('a'.repeat(48)), null);
  assert.match(fixture.manager.subtitleDocument('b'.repeat(48)) ?? '', /Shifted/);
  const view = fixture.manager.list('profile-1')[0]!;
  assert.equal(view.subtitle, true);
  assert.equal(view.position, 120);
});

test('CastManager attaches subtitles to a running cast that started without them', async t => {
  const fixture = managerFixture();
  t.after(() => fixture.manager.shutdown());
  const session = await fixture.manager.startFromPlayer('profile-1', {
    device: 'd1', ticket: 'ticket-1', title: 'Movie', lang: 'eng', cues: [],
  });
  assert.equal(session.subtitle, false);
  const client = fixture.clients[0]!;
  assert.equal(client.loads[0]!.subtitles, undefined);
  client.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 30 };
  const added = await fixture.manager.updateSubtitles('profile-1', session.id, [{ start: 0, end: 1, text: 'Late line' }], { reload: false });
  assert.deepEqual(added, { updated: true, reloaded: true });
  assert.equal(client.loads.length, 2);
  assert.ok(client.loads[1]!.subtitles?.url.includes('a'.repeat(48)));
  assert.equal(client.loads[1]!.position, 30);
  assert.match(fixture.manager.subtitleDocument('a'.repeat(48)) ?? '', /Late line/);
  assert.equal(fixture.manager.list('profile-1')[0]!.subtitle, true);

  const updated = await fixture.manager.updateSubtitles('profile-1', session.id, [{ start: 0, end: 1, text: 'Later line' }], { reload: false });
  assert.deepEqual(updated, { updated: true, reloaded: false });
  assert.equal(client.loads.length, 2);
  assert.match(fixture.manager.subtitleDocument('a'.repeat(48)) ?? '', /Later line/);
});

test('CastManager server-side HA cast prepares media with subtitles and cleans up owned tickets', async t => {
  const fixture = managerFixture();
  fixture.setPrepared({ ticket: 'ha-ticket', cues: [{ start: 0, end: 1, text: 'Sub' }], lang: 'ell', title: 'Episode', markers: [{ kind: 'recap', start: 0, end: 30 }] });
  const session = await fixture.manager.startFromMedia('profile-1', {
    id: 'tt0944947:1:2', type: 'series', position: 15, title: 'Episode title', playerId: 'nemesis_0123456789abcdef',
  });
  assert.equal(session.subtitle, true);
  assert.equal(session.playerId, 'nemesis_0123456789abcdef');
  assert.equal(session.skipMode, 'auto');
  assert.equal(fixture.clients[0]!.loaded!.contentId, 'http://10.0.0.5:8787/api/web/media/ha-ticket/index.m3u8');
  assert.equal(fixture.manager.listForPlayer('nemesis_0123456789abcdef').length, 1);
  fixture.clients[0]!.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 5 };
  await waitFor(() => fixture.clients[0]!.seeks.length > 0);
  assert.deepEqual(fixture.clients[0]!.seeks, [30]);
  const stopped = await fixture.manager.stopForPlayer('nemesis_0123456789abcdef');
  assert.equal(stopped.stopped, 1);
  assert.deepEqual(fixture.closedTickets, ['ha-ticket']);

  // A failed load cleans up the prepared ticket and client.
  const failedClients: FakeCastClient[] = [];
  const failedClosed: string[] = [];
  const failedManager = new CastManager({
    discovery: {
      list: async () => [{ id: 'd', name: 'TV', model: 'Chromecast', host: '10.0.0.2', port: 8009 }],
      find: async () => ({ id: 'd', name: 'TV', model: 'Chromecast', host: '10.0.0.2', port: 8009 }),
    },
    baseUrl: () => 'http://10.0.0.5:8787',
    closeEntry: ticket => { failedClosed.push(ticket); },
    prepareMedia: async () => ({ ticket: 'ha-ticket-2', cues: [] }),
    clientFactory: () => {
      const client = new FakeCastClient();
      client.failWith = new Error('LOAD_FAILED');
      failedClients.push(client);
      return client;
    },
  });
  t.after(() => failedManager.shutdown());
  await assert.rejects(() => failedManager.startFromMedia('profile-1', { id: 'tt1' }), /LOAD_FAILED/);
  assert.deepEqual(failedClosed, ['ha-ticket-2']);
  assert.equal(failedClients[0]!.closed, true);

  // Missing devices and tickets produce user-facing errors.
  const empty = new CastManager({
    discovery: { list: async () => [], find: async () => undefined },
    baseUrl: () => 'http://10.0.0.5:8787',
  });
  await assert.rejects(() => empty.startFromPlayer('p', { ticket: 'x' }), /No Google Cast devices/);
  const noTicketManager = new CastManager({
    discovery: { list: async () => [{ id: 'd', name: 'TV', model: 'Chromecast', host: '10.0.0.2', port: 8009 }], find: async () => ({ id: 'd', name: 'TV', model: 'Chromecast', host: '10.0.0.2', port: 8009 }) },
    baseUrl: () => 'http://10.0.0.5:8787',
    entryExists: () => false,
  });
  await assert.rejects(() => noTicketManager.startFromPlayer('p', { ticket: 'gone' }), /no longer open/);
  empty.shutdown();
  noTicketManager.shutdown();
  fixture.manager.shutdown();
});

test('cast HTTP routes list devices, start/update/stop sessions and serve the VTT document', async t => {
  const ctx = await createTestContext();
  t.after(() => ctx.close());
  const fixture = managerFixture();
  t.after(() => fixture.manager.shutdown());
  registerCastRoutes(ctx.app, fixture.manager);
  const account = await seedAccount(ctx.services, ctx.config);

  const unauth = await ctx.app.request('/api/cast/devices');
  assert.equal(unauth.status, 401);

  const devices = await (await ctx.app.request('/api/cast/devices', { headers: account.headers })).json() as any;
  assert.equal(devices.devices[0].name, 'Living Room');

  const start = await ctx.app.request('/api/cast/start', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      device: 'd1', ticket: 'ticket-1', title: 'Movie', position: 5, lang: 'ell',
      cues: [{ start: 0, end: 1.5, text: 'Hello' }],
    }),
  });
  assert.equal(start.status, 201);
  const payload = await start.json() as any;
  assert.equal(payload.session.subtitle, true);
  const token = 'a'.repeat(48);
  const subtitle = await ctx.app.request(`/api/cast/subtitles/${token}.vtt`);
  assert.equal(subtitle.status, 200);
  assert.equal(subtitle.headers.get('content-type'), 'text/vtt; charset=utf-8');
  assert.match(await subtitle.text(), /Hello/);
  assert.equal((await ctx.app.request('/api/cast/subtitles/nope.vtt')).status, 404);

  const update = await ctx.app.request('/api/cast/subtitles', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id, cues: [{ start: 0, end: 1, text: 'Changed' }] }),
  });
  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), { updated: true, reloaded: false });
  assert.match(await (await ctx.app.request(`/api/cast/subtitles/${token}.vtt`)).text(), /Changed/);

  fixture.clients[0]!.status = { mediaSessionId: 1, playerState: 'PLAYING', currentTime: 10 };
  const skipped = await ctx.app.request('/api/cast/skip', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id }),
  });
  assert.equal(skipped.status, 200);
  assert.deepEqual(await skipped.json(), { skipped: true, from: 10, to: 100 });
  const sought = await ctx.app.request('/api/cast/seek', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id, position: 12 }),
  });
  assert.equal(sought.status, 200);
  assert.deepEqual(await sought.json(), { position: 12 });

  const pauseRes = await ctx.app.request('/api/cast/pause', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id }),
  });
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json() as any).playerState, 'PAUSED');
  const playRes = await ctx.app.request('/api/cast/play', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id }),
  });
  assert.equal(playRes.status, 200);
  assert.equal((await playRes.json() as any).playerState, 'PLAYING');
  const detail = await (await ctx.app.request(`/api/cast/status?sessionId=${payload.session.id}`, { headers: account.headers })).json() as any;
  assert.equal(detail.session.id, payload.session.id);
  assert.equal(detail.session.playerState, 'PLAYING');
  assert.equal(detail.session.currentTime, 12);
  assert.equal(fixture.clients[0]!.pauses, 1);
  assert.equal(fixture.clients[0]!.plays, 1);

  const status = await (await ctx.app.request('/api/cast/status', { headers: account.headers })).json() as any;
  assert.equal(status.sessions.length, 1);
  const stop = await ctx.app.request('/api/cast/stop', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: payload.session.id }),
  });
  assert.equal(stop.status, 200);
  assert.equal((await ctx.app.request(`/api/cast/subtitles/${token}.vtt`)).status, 404);

  const gone = await ctx.app.request('/api/cast/start', {
    method: 'POST', headers: { ...account.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ device: 'd1', ticket: 'missing', cues: [] }),
  });
  assert.equal(gone.status, 410);
});

test('local HA bridge handles one-shot cast requests and forwards the player session', { timeout: 8000 }, async t => {
  const server = createServer();
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\nemesis-cast-' + process.pid : join(tmpdir(), 'nemesis-cast-' + process.pid + '.sock');
  const seen: Array<Record<string, unknown>> = [];
  const stop = attachControl(server, endpoint, async token => {
    if (token !== 'paired') throw Error();
    return { sessionId: 'session-1', expiresAt: new Date(Date.now() + 60000).toISOString() } as AuthContext;
  }, undefined, 900, async request => {
    seen.push(request);
    return { ok: true, command: request.command };
  });
  t.after(() => { stop(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const id = 'nemesis_0123456789abcdef';
  const local = connect(endpoint);
  const input = createInterface({ input: local })[Symbol.asyncIterator]();
  local.write(JSON.stringify({ cast: { command: 'start', player: id, id: 'tt1' } }) + '\n');
  const reply = JSON.parse((await input.next()).value!);
  assert.deepEqual(reply, { ok: true, command: 'start' });
  assert.equal(seen[0]!.authSessionId, undefined);
  local.destroy();

  const device = new WebSocket('ws://127.0.0.1:' + addr.port + '/api/player/control/' + id, { headers: { Authorization: 'Bearer paired' } });
  await once(device, 'open');
  const second = connect(endpoint);
  const secondInput = createInterface({ input: second })[Symbol.asyncIterator]();
  second.write(JSON.stringify({ cast: { command: 'stop', player: id } }) + '\n');
  await secondInput.next();
  assert.equal(seen[1]!.authSessionId, 'session-1');
  second.destroy();
  device.close();
});
