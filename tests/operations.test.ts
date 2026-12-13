import {parseSensors,directSensors} from '../src/homeassistant/sensors.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Operations } from '../src/homeassistant/operations.js';
import { createTestContext,seedAccount } from './helpers.js';

test('operations inventories paired devices, protects controls and retains bounded state offline',async t=>{
  const ctx=await createTestContext();
  t.after(()=>ctx.close());
  const player='nemesis_0123456789abcdef';
  const readings=parseSensors([
    [player,'binary_sensor.lounge_playing','Playing','off',''],
    [player,'sensor.lounge_position','Position','0','s'],
    [player,'switch.unrelated','Other','on',''],
    ['nemesis_1123456789abcdef','sensor.other','Other','PRIVATE','']
  ]);
  const ops=new Operations(ctx.db,true,async()=>readings);
  await ops.init();
  ops.register(ctx.app);
  const a=await seedAccount(ctx.services,ctx.config,{subject:'ha:owner'});
  const b=await seedAccount(ctx.services,ctx.config,{subject:'other'});
  const device=await ctx.services.auth.loginAsDev({sub:a.subject,platform:'androidtv',profileId:a.profileId});
  const session=(await ctx.services.auth.authenticate(device.accessToken)).sessionId;
  const get=async(headers=a.headers)=>(await ctx.app.request('/api/operations',{headers})).json() as Promise<any>;
  assert.equal((await get(b.headers)).players.length,0);
  await ctx.db.execute("UPDATE sessions SET device_name='TV' WHERE id=?",[session]);
  const old=await ctx.services.auth.loginAsDev({sub:a.subject,platform:'androidtv',profileId:a.profileId,deviceName:'TV'});
  const oldSession=(await ctx.services.auth.authenticate(old.accessToken)).sessionId;
  await ctx.db.execute("UPDATE sessions SET created_at='2024-01-01',last_seen_at='2024-02-01' WHERE id=?",[oldSession]);
  const inventory=await get();
  assert.equal(inventory.players.length,1);
  const first=inventory.players[0];
  assert.equal(first.earlier,1);
  ops.report(oldSession,{name:'TV',playback:'stopped'},()=>{});
  assert.equal((await get()).players.length,2);
  ops.offline(oldSession);
  await ctx.db.execute("UPDATE sessions SET revoked_at='now' WHERE id=?",[oldSession]);
  assert.equal(first.online,false);
  assert.notEqual(first.id,session);
  const send=(action:string)=>ctx.app.request('/api/operations/'+first.id+'/'+action,{headers:a.headers,method:'POST'});
  assert.equal((await send('update')).status,403);
  await ctx.db.execute("UPDATE sessions SET platform='ingress' WHERE id=?",[a.sessionId]);
  assert.equal((await send('update')).status,409);
  let command='';
  ops.report(session,{name:'TV',playback:'paused',details:{app_version:'6.7.0',poster:'PRIVATE'},
    operations:{update:'idle',progress:999,sync:'Current'}},line=>{command=line},player);
  const sensorPage=async()=>await (await ctx.app.request('/api/operations?sensors=1',{headers:a.headers})).json() as any;
  const page=await sensorPage();
  assert.equal(page.players[0].sensors.length,2);
  assert.equal(page.players[0].registered,true);
  assert.equal(page.players[0].sensors[1].value,'0');
  assert.equal(JSON.stringify(page).includes('PRIVATE'),false);
  assert.equal(JSON.stringify(page).includes(player),false);
  const direct=directSensors({playback:'paused',details:{position:0,source:'https://PRIVATE'}});
  assert.equal(direct.length,24);
  assert.equal(direct.find(s=>s.name==='Playback position')?.value,'0');
  assert.equal(direct.find(s=>s.name==='Playback active')?.value,'on');
  assert.equal(JSON.stringify(direct).includes('PRIVATE'),false);
  await ctx.db.execute("UPDATE sessions SET platform='web' WHERE id=?",[a.sessionId]);
  assert.equal((await sensorPage()).players[0].registered,false);
  await ctx.db.execute("UPDATE sessions SET platform='ingress' WHERE id=?",[a.sessionId]);
  assert.equal((await send('shell')).status,400);
  assert.equal((await send('diagnose')).status,202);
  assert.equal(JSON.parse(command).action,'diagnose');
  assert.equal((await send('update')).status,429);
  const live=(await get()).players[0];
  assert.equal(live.online,true);
  assert.equal(live.progress,100);
  assert.equal(JSON.stringify(live).includes('PRIVATE'),false);
  ops.offline(session);
  const offline=(await get()).players[0];
  assert.equal(offline.online,false);
  assert.equal(offline.version,'6.7.0');
  await ctx.db.execute("UPDATE sessions SET revoked_at='now' WHERE id=?",[session]);
  assert.equal((await get()).players.length,0);
});
