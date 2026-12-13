// One fixed, read-only template per refresh. No client-supplied template or entity IDs.
const template = `{% set ns = namespace(rows=[]) %}
{% for id in integration_entities('nemesis_player') | select('match','^(binary_)?sensor[.]') %}
  {% for domain, player in device_attr(id,'identifiers') or [] if domain == 'nemesis_player' %}
    {% set ns.rows = ns.rows + [[player,id,state_attr(id,'friendly_name') or id,states(id),state_attr(id,'unit_of_measurement') or '']] %}
  {% endfor %}
{% endfor %}
{{ ns.rows | to_json }}`;
export type Reading = {name:string; entity:string; value:string; unit:string};
export type Inventory = Map<string,Reading[]>;

export function parseSensors(rows: unknown): Inventory {
  if (!Array.isArray(rows)) throw Error('Invalid entity response');
  const result: Inventory = new Map();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 5 || !row.every(v=>typeof v==='string')) continue;
    const [player,entity,name,state,unit] = row as [string,string,string,string,string];
    if (!/^nemesis_[0-9a-f]{16}$/.test(player) || !/^(binary_)?sensor\.[a-z0-9_]+$/.test(entity)) continue;
    const values = result.get(player) ?? [];
    values.push({entity,name:name.slice(0,160),value:state.slice(0,255),unit:unit.slice(0,18)});
    result.set(player,values);
  }
  return result;
}

let cache: {until:number; request:Promise<Inventory>} | undefined;
export async function readSensors(): Promise<Inventory> {
  const token=process.env.SUPERVISOR_TOKEN;
  if (!token || !process.env.NEMESIS_HA_SOCKET) return new Map();
  if (!cache || cache.until<Date.now()) {
    const request = fetch('http://supervisor/core/api/template',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({template})
    }).then(async response=>{
      if(!response.ok) throw Error('Home Assistant unavailable');
      return parseSensors(await response.json());
    });
    cache={until:Date.now()+3500,request};
  }
  return cache.request;
}

// Direct readings are useful for unregistered tablets and standalone servers.
// Keep missing readings distinct from real zeros. Never include player URLs.
export function directSensors(m:Record<string,unknown>):Reading[] {
  const d=(m.details ?? {}) as Record<string,unknown>;
  const playback=String(m.playback ?? 'stopped');
  const readings:Reading[]=[];
  function add(name:string,v:unknown,unit='') {
    const value=typeof v==='number' && Number.isFinite(v) ? String(v)
      : typeof v==='string' && !v.includes('://') ? v.slice(0,160) : '';
    readings.push({name,entity:'',value:value||'unavailable',unit});
  }
  add('Player connected','on');
  add('Playback active',['playing','paused','buffering'].includes(playback)?'on':'off');
  for(const s of ['Playing','Paused','Buffering']) add(s,playback===s.toLowerCase()?'on':'off');
  add('Playback status',playback);
  add('Playback session',playback);
  add('Current title',d.title);
  add('Media type',d.media_type);
  add('IMDb ID',d.imdb_id);
  add('Season',d.season);
  add('Episode number',d.episode_number);
  add('Episode title',d.episode_title);
  add('Playback position',d.position,'s');
  add('Media duration',d.duration,'s');
  add('Time remaining',d.remaining,'s');
  add('Playback progress',d.progress,'%');
  add('Video resolution',d.resolution);
  add('Playback source',d.source);
  add('Playback engine',d.player);
  add('Foreground app',d.foreground);
  add('Last remote or touch activity',d.activity);
  add('App version',d.app_version);
  add('Last playback report',d.updated_at);
  return readings;
}
