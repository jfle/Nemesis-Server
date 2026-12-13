import type { Services } from '../services.js';

type Season = { seasonNumber: number; episodeCount: number | null };
type Target = { tmdb_id:string; season:number|null; episode:number|null; event_type:string; occurred_at:string };

export function seriesComplete(seasons: Season[], targets: Target[]) {
  const title = targets.find(e => e.season == null && e.episode == null);
  const done = (e: Target) => e.event_type === 'watched' || e.event_type === 'finish';
  if (title && targets.every(e=>e.occurred_at <= title.occurred_at)) return done(title);
  const regular = seasons.filter(s=>s.seasonNumber > 0);
  if (!regular.length) return false;
  return regular.every(s=>{
    const count = s.episodeCount;
    if (!count || count < 1) return false;
    const rows = targets.filter(e=>e.season===s.seasonNumber);
    const season = rows.find(e=>e.episode==null);
    const byEpisode = new Map(rows.map(e=>[e.episode,e]));
    for(let i=1;i<=count;i++) {
      const events = [byEpisode.get(i),season,title].filter((e):e is Target=>!!e);
      const last = events.sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at))[0];
      if (!last || !done(last)) return false;
    }
    return true;
  });
}

// Read from local cache on the request path. Only warm metadata for shows with history.
const pending = new Set<string>();
const queue = new Map<string,Services>();
function drain() {
  while (pending.size < 3 && queue.size) {
    const [id,services] = queue.entries().next().value!;
    queue.delete(id);
    pending.add(id);
    services.metadata.details('series',id).catch(()=>null).finally(()=>{
      pending.delete(id);
      retryAfter.set(id,Date.now()+300000);
      if(retryAfter.size>2000) retryAfter.delete(retryAfter.keys().next().value!);
      drain();
    });
  }
}
const retryAfter = new Map<string,number>();
function warm(services: Services, id: string) {
  if (queue.size >= 500 || pending.has(id) || (retryAfter.get(id) ?? 0)>Date.now()) return;
  queue.set(id,services);
  drain();
}

export async function completion(services: Services, profile: string, library: string) {
  const series = await services.db.query<{tmdb_id:string;payload:string|null;expires_at:string}>(
    `SELECT i.tmdb_id,c.payload,c.expires_at FROM library_items i
     JOIN libraries l ON i.library_id=l.id
     LEFT JOIN metadata_cache c ON c.cache_key='details:v2:series:'||i.tmdb_id
     WHERE l.profile_id=? AND l.id=? AND i.media_type='series' AND i.removed_at IS NULL`,[profile,library]);
  const events = await services.db.query<Target>(
    "SELECT tmdb_id,season,episode,event_type,occurred_at FROM latest_viewing_events WHERE profile_id=? AND media_type='series'",[profile]);
  const groups = new Map<string,Target[]>();
  for (const e of events) {
    if(!groups.has(e.tmdb_id)) groups.set(e.tmdb_id,[]);
    groups.get(e.tmdb_id)!.push(e);
  }
  const ids = new Set<string>();
  for (const row of series) {
    const targets = groups.get(row.tmdb_id);
    if(!targets?.length) continue;
    if(!row.payload || Date.parse(row.expires_at)<Date.now()) warm(services,row.tmdb_id);
    let seasons: Season[] = [];
    try { seasons = JSON.parse(row.payload || '{}')?.seasons || []; } catch {}
    if(seriesComplete(seasons,targets)) ids.add(row.tmdb_id);
  }
  return ids;
}
