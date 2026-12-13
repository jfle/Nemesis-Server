import { directSensors, readSensors, type Inventory } from './sensors.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '../db/types.js';
import type { AuthContext } from '../types.js';
import type { App } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';

type Live = { send: (line: string) => void; seen: number; data: ReturnType<typeof snapshot>;
  readings: ReturnType<typeof directSensors>; saved: number; request?: { id: string; action: string; at: number } };
type Device = { id: string; platform: string; created_at: string; device_name: string; last_seen_at: string; seen: number; data: string };
const key = (id: string) => createHash('sha256').update(id).digest('hex').slice(0,24);
const label = (v: unknown) => typeof v === 'string' ? v.slice(0,120) : '';
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : 0;

// Never retain the full player payload (poster, source URLs, etc.).
function snapshot(m: Record<string,unknown>, player:string) {
  const d = (m.details ?? {}) as Record<string,unknown>;
  const o = (m.operations ?? {}) as Record<string,unknown>;
  return {
    player, name: label(m.name), version: label(d.app_version), playback: label(m.playback),
    title: label(d.title), subtitles: label(d.subtitles), sync: label(o.sync),
    items: count(o.items), lastSync: count(o.lastSync), error: label(o.error),
    update: label(o.update), latest: label(o.latest), progress: Math.min(100,count(o.progress)),
    attempt: count(o.attempt), freeMb: count(o.freeMb), diagnosticsAt: count(o.diagnosticsAt),
    ack: label(o.ack), supported: typeof o.update === 'string'
  };
}

export class Operations {
  private live = new Map<string, Live>();
  constructor(private db: Database, private ingressOnly: boolean, private sensors = readSensors) {}

  async init() {
    await this.db.exec(`CREATE TABLE IF NOT EXISTS operations_state (
      session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      seen INTEGER NOT NULL, data TEXT NOT NULL)`);
  }

  report(session: string, m: Record<string,unknown>, send: Live['send'], player = '') {
    const old = this.live.get(session);
    const data = snapshot(m,player);
    const seen = Date.now();
    const save = !old || old.data.player !== player || seen - old.saved > 60000 || old.data.update !== data.update ||
      old.data.playback !== data.playback || old.data.error !== data.error;
    this.live.set(session,{send,seen,data,readings:directSensors(m),saved:save ? seen : old.saved,...(old?.request && {request:old.request})});
    if (save) void this.db.execute('INSERT OR REPLACE INTO operations_state(session,seen,data) VALUES(?,?,?)',
      [session,seen,JSON.stringify(data)]).catch(() => console.warn('Player snapshot unavailable'));
  }

  offline(session: string) { this.live.delete(session); }

  private async devices(auth: AuthContext) {
    return this.db.query<Device>(`SELECT s.id,s.platform,s.created_at,s.device_name,s.last_seen_at,o.seen,o.data FROM sessions s
      LEFT JOIN operations_state o ON s.id=o.session
      WHERE s.profile_id=? AND s.revoked_at IS NULL AND s.expires_at>?
      AND (s.platform IN ('android','androidtv') OR o.session IS NOT NULL)
      ORDER BY s.device_name,s.id`,[auth.profileId,new Date().toISOString()]);
  }

  register(app: App) {
    const canControl = async (a: AuthContext) => a.role === 'owner' && (!this.ingressOnly ||
      !!await this.db.queryOne("SELECT id FROM sessions WHERE id=? AND platform='ingress' AND subject LIKE 'ha:%'",[a.sessionId]));
    app.get('/api/operations',requireAuth(),async c => {
      const auth = c.get('auth');
      if (auth.role !== 'owner') return c.json({error:{message:'Profile owner required.'}},403);
      c.header('Cache-Control','private, no-store');
      // Collapse only dormant, never-reported pairings superseded by a later pairing.
      // Independently reporting devices with identical display names remain distinct.
      const control = await canControl(auth);
      const showSensors = c.req.query('sensors') === '1';
      let inventory: Inventory = new Map();
      let sensorError = false;
      if (showSensors && control) {
        try { inventory = await this.sensors(); } catch { sensorError = true; }
      }
      const rows = await this.devices(auth);
      const newest = new Map<string,Device>();
      const group = (row:Device)=>JSON.stringify([row.platform,row.device_name]);
      for (const row of rows) {
        const previous = newest.get(group(row));
        if (!previous || previous.created_at < row.created_at) newest.set(group(row),row);
      }
      const earlier = new Map<string,number>();
      const visible = rows.filter(row=>{
        const current = newest.get(group(row))!;
        if (!row.device_name || row === current || row.data || this.live.has(row.id) ||
            row.last_seen_at >= current.created_at) return true;
        earlier.set(current.id,(earlier.get(current.id) ?? 0)+1);
        return false;
      });
      const players = visible.map(row => {
        const live = this.live.get(row.id);
        const data = live?.data ?? (row.data ? JSON.parse(row.data) : {});
        const req = live?.request;
        const receipt = !req ? '' : req.action + (data.ack === req.id ? ' received' :
          Date.now()-req.at > 20000 ? ' timed out' : ' sent');
        const {player,...summary} = data;
        const entities = inventory.get(player);
        const sensors = showSensors ? entities ?? live?.readings ?? [] : undefined;
        return {...summary,sensors,registered:!!entities,earlier:earlier.get(row.id) ?? 0,id:key(row.id),name:data.name || row.device_name || 'Android player',
          online:!!live, seen:live?.seen ?? row.seen ?? Date.parse(row.last_seen_at), receipt};
      });
      return c.json({players,control,sensorError});
    });
    app.post('/api/operations/:id/:action',requireAuth(),async c => {
      const auth = c.get('auth');
      if (!await canControl(auth)) return c.json({error:{message:'Use the owner console in Home Assistant.'}},403);
      const action = c.req.param('action');
      if (!['diagnose','sync','check','update'].includes(action)) return c.json({error:{message:'Unknown action.'}},400);
      const row = (await this.devices(auth)).find(d => key(d.id) === c.req.param('id'));
      const live = row && this.live.get(row.id);
      if (!live?.data.supported) return c.json({error:{message:'Player offline or upgrade required.'}},409);
      const at = Date.now();
      if (live.request && at-live.request.at < 3000) return c.json({error:{message:'Wait for the player.'}},429);
      const id = randomUUID();
      live.send(JSON.stringify({command:'operations',action,request:id}));
      live.request = {action,id,at};
      return c.json({sent:true},202);
    });
  }
}
