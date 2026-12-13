import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';
import { attachControl } from '../src/homeassistant/control.js';
import type { AuthContext } from '../src/types.js';

test('local HA bridge authenticates the player and routes state, commands and replies', {timeout: 8000}, async t => {
  const server = createServer();
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\nemesis-' + process.pid : join(tmpdir(), 'nemesis-' + process.pid + '.sock');
  const stop = attachControl(server, endpoint, async token => {
    if (token !== 'paired') throw Error();
    return { sessionId: 'session', expiresAt: new Date(Date.now()+60000).toISOString() } as AuthContext;
  }, undefined, 900);
  t.after(() => {stop();server.close()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();
  assert.ok(addr && typeof addr!=='string');
  const id='nemesis_0123456789abcdef';
  const url='ws://127.0.0.1:'+addr.port+'/api/player/control/'+id;
  const rejected=new WebSocket(url,{headers:{Authorization:'Bearer invalid'}});
  await once(rejected,'error');
  const device=new WebSocket(url,{headers:{Authorization:'Bearer paired'}});
  await once(device,'open');
  const local=connect(endpoint);
  const input=createInterface({input:local})[Symbol.asyncIterator]();
  local.write(JSON.stringify({player:id})+'\n');
  const read=async()=>JSON.parse((await input.next()).value!);
  assert.equal((await read()).event,'offline');
  device.send(JSON.stringify({event:'state',playback:'idle',name:'TV'}));
  assert.equal((await read()).playback,'idle');
  const msg=once(device,'message');
  local.write('{"command":"browse","request":"x"}\n');
  assert.equal(JSON.parse((await msg)[0].toString()).command,'browse');
  device.send('{"event":"browse","request":"x","items":[]}');
  assert.equal((await read()).request,'x');
  // A responsive socket with no fresh application state must expire.
  assert.equal((await read()).event,'offline');
  local.destroy();
});
