// Home Assistant add-on only. The broker owns retained discovery records. HA
// reads player topics directly, so a server restart does not interrupt cinema.
import { readFileSync } from 'node:fs';

const version = (() => {
  try { return /^version:\s*"?([^"\s]+)/m.exec(readFileSync(new URL('./config.yaml', import.meta.url), 'utf8'))?.[1] ?? null; } catch { return null; }
})();
const origin = { name: 'Nemesis Server', ...(version ? { sw_version: version } : {}) };
const active = ['playing', 'paused', 'buffering'];
const fields = {
  media_type: ['Media type', 'mdi:movie'],
  imdb_id: ['IMDb ID', 'mdi:identifier'],
  season: ['Season', 'mdi:television-classic'],
  episode_number: ['Episode number', 'mdi:numeric'],
  episode_title: ['Episode title', 'mdi:movie-open'],
  position: ['Playback position', 'mdi:timer-outline', 's'],
  duration: ['Media duration', 'mdi:timer', 's'],
  remaining: ['Time remaining', 'mdi:timer-sand', 's'],
  progress: ['Playback progress', 'mdi:progress-clock', '%'],
  resolution: ['Video resolution', 'mdi:high-definition'],
  source: ['Playback source', 'mdi:source-branch'],
  player: ['Playback engine', 'mdi:play-box'],
  app_version: ['App version', 'mdi:information'],
  updated_at: ['Last playback report', 'mdi:clock-check'],
};

export function discovery(id, name) {
  if (!/^nemesis_[0-9a-f]{16}$/.test(id)) return [];
  const base = 'nemesis/player/' + id;
  const device = { identifiers: [id] };
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g,'') || id;
  const configs = [];
  function add(domain, key, label, options) {
    configs.push(['homeassistant/' + domain + '/' + id + '/server_' + key + '/config', {
      name: label, unique_id: id + '_server_' + key, device, origin,
      default_entity_id: domain + '.' + slug + '_nemesis_' + key,
      ...(key === 'connected' || options.availability ? {} : {availability_topic: base + '/availability'}),
      ...options,
    }]);
  }
  add('binary_sensor','connected','Player connected',{
    device_class:'connectivity', state_topic:base+'/availability', payload_on:'online', payload_off:'offline'
  });
  for (const [key,label,states] of [
    ['active','Playback active',active],['playing','Playing',['playing']],
    ['paused','Paused',['paused']],['buffering','Buffering',['buffering']],
  ]) {
    add('binary_sensor',key,label,{
      state_topic:base+'/playback',
      value_template:"{{ 'ON' if value in "+JSON.stringify(states)+" else 'OFF' }}",
      icon: 'mdi:' + ({active:'movie-open',playing:'play',paused:'pause',buffering:'loading'})[key]
    });
  }
  add('sensor','session','Playback session',{
    state_topic:base+'/playback', json_attributes_topic:base+'/details', icon:'mdi:play-box-outline',
    device_class:'enum', options:[...active,'stopped']
  });
  for (const [key,[label,icon,unit]] of Object.entries(fields)) {
    const attributes = {icon,state_topic:base+'/details',
      value_template:'{{ value_json.'+key+" | default('None') }}"};
    if (unit) attributes.unit_of_measurement=unit;
    if (unit==='s') attributes.device_class='duration';
    if (key==='updated_at') attributes.device_class='timestamp';
    if (key==='app_version'||key==='updated_at') attributes.entity_category='diagnostic';
    // No invented zero progress for an idle player, a live stream or an
    // older client. A field becomes available when it has a real value.
    const availability = [
      {topic:base+'/availability'},
      {topic:base+'/details',value_template:"{{ 'online' if value_json."+key+" is defined else 'offline' }}"}
    ];
    add('sensor',key,label,{...attributes,availability,availability_mode:'all'});
  }
  return configs;
}

export function register(client) {
  const devices = new Map();
  const publish = (topic, body) => client.publish(topic, JSON.stringify(body), {qos:1,retain:true});
  function announce(id, name) {
    for (const [topic, config] of discovery(id,name)) publish(topic,config);
  }
  client.on('message',(topic,payload)=>{
    if (topic==='homeassistant/status' && payload.toString()==='online') {
      for (const [id,name] of devices) announce(id,name);
      return;
    }
    const match = /^homeassistant\/sensor\/(nemesis_[0-9a-f]{16})\/playback\/config$/.exec(topic);
    if (!match || payload.length>8192) return;
    const id=match[1];
    if (!payload.length) {
      devices.delete(id);
      for (const [key] of discovery(id,id)) client.publish(key,'',{qos:1,retain:true});
      return;
    }
    let config;
    try { config=JSON.parse(payload.toString()); } catch { return; }
    if (config?.state_topic!=='nemesis/player/'+id+'/playback' ||
        config.unique_id!==id+'_playback' || config.device?.identifiers?.[0]!==id) return;
    const name=String(config.device.name||id).slice(0,80);
    if (devices.get(id)===name) return;
    devices.set(id,name);
    announce(id,name);
    console.log('[nemesis-addon] Registered player sensors. Devices: '+devices.size);
  });
  client.on('connect',()=>{
    devices.clear();
    client.subscribe(['homeassistant/status','homeassistant/sensor/+/playback/config'], {qos:1});
    console.log('[nemesis-addon] MQTT discovery connected');
  });
}

/**
 * The broker address and login paired players get from GET
 * /api/home-assistant/mqtt (home network listener only). Supervisor names the
 * broker by its internal host (core-mosquitto); players reach it on the home
 * network address of the Home Assistant host instead.
 */
export function shareBroker(data, lanIp, env = process.env) {
  const internal = !/^\d+\.\d+\.\d+\.\d+$/.test(String(data?.host ?? '')) || String(data.host).startsWith('172.30.');
  const host = internal ? lanIp : data.host;
  if (!host || !data?.port) {
    delete env.NEMESIS_MQTT_BROKER;
    return;
  }
  env.NEMESIS_MQTT_BROKER = (data.ssl ? 'ssl' : 'tcp') + '://' + host + ':' + Number(data.port);
  env.NEMESIS_MQTT_USERNAME = data.username ?? '';
  env.NEMESIS_MQTT_PASSWORD = data.password ?? '';
}

export async function startDiscovery({ lanIp = null } = {}) {
  let retry;
  function later() {
    clearTimeout(retry);
    retry=setTimeout(start,60000);
    retry.unref();
  }
  async function start() {
    try {
      const token=process.env.SUPERVISOR_TOKEN;
      if (!token) throw Error();
      const response=await fetch('http://supervisor/services/mqtt',{
        headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(5000),redirect:'error'
      });
      if (!response.ok) throw Error();
      const {data}=await response.json();
      if (!data?.host || !data.port) throw Error();
      shareBroker(data, lanIp);
      const {connect}=await import('mqtt');
      const client=connect({
        protocol:data.ssl?'mqtts':'mqtt',host:data.host,port:Number(data.port),
        username:data.username,password:data.password,
        clean:true,connectTimeout:10000,reconnectPeriod:0
      });
      register(client);
      client.on('error',()=>console.warn('[nemesis-addon] MQTT connection failed'));
      client.once('close',()=>{client.end(true);later()});
    } catch {
      console.warn('[nemesis-addon] MQTT service unavailable. Retrying in one minute.');
      later();
    }
  }
  await start();
}
