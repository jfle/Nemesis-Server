import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext,seedAccount } from './helpers.js';

test('Remaining and Watched partition saved titles, including gaps and new episodes',async t=>{
  const ctx=await createTestContext();
  t.after(()=>ctx.close());
  const {services,config,db,app}=ctx;
  const {profileId,headers}=await seedAccount(services,config);
  const lib=services.library;
  const id=(await lib.listLibraries(profileId))[0]!.id;
  const series=await lib.addItem(profileId,id,{mediaType:'series',tmdbId:'101',title:'Show'});
  const movie=await lib.addItem(profileId,id,{mediaType:'movie',tmdbId:'202',title:'Film'});
  const category=async (name:string)=>{
    const res=await app.request('/api/libraries/'+id+'/items?category='+name,{headers});
    assert.equal(res.status,200);
    const page=await res.json() as any;
    assert.equal(page.total,page.items.length);
    return page.items.map((item:any)=>item.title).sort();
  };
  const episodes=(n:number)=>db.execute("INSERT OR REPLACE INTO metadata_cache(cache_key,payload,fetched_at,expires_at) VALUES('details:v2:series:101',?,'2020-01-01','2099-01-01')",
    [JSON.stringify({seasons:[{seasonNumber:0,episodeCount:8},{seasonNumber:1,episodeCount:n}]})]);
  await episodes(3);
  const watch=(episode:number,watched=true)=>lib.setSeriesProgressWatched(profileId,series.id,{season:1,episode,watched});
  await watch(1); await watch(3);
  await lib.setItemWatched(profileId,movie.id,true);
  assert.deepEqual(await category('remaining'),['Show']);
  assert.deepEqual(await category('watched'),['Film']);
  await watch(2);
  assert.deepEqual(await category('watched'),['Film','Show']);
  assert.deepEqual(await category('remaining'),[]);
  await episodes(4);
  assert.deepEqual(await category('remaining'),['Show']);
  await lib.setItemWatched(profileId,movie.id,false);
  assert.deepEqual(await category('remaining'),['Film','Show']);
});
