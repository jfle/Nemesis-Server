/** Google Cast device discovery: mDNS, a fast /24 eureka-info fallback, and manual overrides. */
import { networkInterfaces } from 'node:os';
import { queryMdns, devicesFromRecords, type MdnsDevice } from './mdns.js';

export type CastDevice = {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
};

export type DiscoveryOptions = {
  lanIp?: string | null;
  configuredDevices?: string | null;
  mdns?: () => Promise<MdnsDevice[]>;
  scanSubnet?: boolean;
  probe?: (ip: string, port?: number, timeoutMs?: number) => Promise<CastDevice | null>;
  cacheMs?: number;
  now?: () => number;
};

function ipv4In(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : 'http://' + value);
    const host = url.hostname;
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && !host.startsWith('127.') ? host : null;
  } catch {
    return null;
  }
}

export function localLanIp(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.') && !item.address.startsWith('172.30.')) {
        return item.address;
      }
    }
  }
  return null;
}

/** Parses `NEMESIS_CAST_DEVICES`: comma-separated IPs or `Name=IP[:8009]`. */
export function parseConfiguredDevices(raw: string | null | undefined): Array<{ name?: string; host: string; port: number }> {
  if (!raw) return [];
  const out: Array<{ name?: string; host: string; port: number }> = [];
  for (const chunk of raw.split(',')) {
    const item = chunk.trim();
    if (!item) continue;
    let name: string | undefined;
    let address = item;
    const eq = item.indexOf('=');
    if (eq > 0) {
      name = item.slice(0, eq).trim() || undefined;
      address = item.slice(eq + 1).trim();
    }
    const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(address);
    if (!match) continue;
    const port = match[2] ? Number(match[2]) : 8009;
    if (port > 0 && port <= 65535) out.push({ ...(name ? { name } : {}), host: match[1]!, port });
  }
  return out;
}

/** Reads the Chromecast's local eureka endpoint (port 8008) for its name and id. */
export async function probeEureka(ip: string, port = 8008, timeoutMs = 600): Promise<CastDevice | null> {
  try {
    const response = await fetch(`http://${ip}:${port}/setup/eureka_info?options=detail`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (!response.ok) return null;
    const data = await response.json() as Record<string, any>;
    if (!data || typeof data !== 'object') return null;
    const info = (data.device_info ?? {}) as Record<string, unknown>;
    const id = [info.uuid, data.ssdp_udn, data.uma_client_id].find((v): v is string => typeof v === 'string' && v.length > 0);
    const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : ip;
    const model = [info.model_name, info.model].find((v): v is string => typeof v === 'string' && v.length > 0) || 'Google Cast';
    return { id: id || ip, name, model, host: ip, port: 8009 };
  } catch {
    return null;
  }
}

export function subnetHosts(ip: string): string[] {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return [];
  const base = parts.slice(0, 3).join('.');
  const hosts: string[] = [];
  for (let n = 1; n <= 254; n++) {
    const host = `${base}.${n}`;
    if (host !== ip) hosts.push(host);
  }
  return hosts;
}

async function scanSubnet(ip: string, probe: NonNullable<DiscoveryOptions['probe']>): Promise<CastDevice[]> {
  const hosts = subnetHosts(ip);
  const found: CastDevice[] = [];
  let index = 0;
  const workers = Array.from({ length: 48 }, async () => {
    while (index < hosts.length) {
      const host = hosts[index++]!;
      const device = await probe(host, 8008, 550).catch(() => null);
      if (device) found.push(device);
    }
  });
  await Promise.all(workers);
  return found;
}

export class CastDiscovery {
  private cache: CastDevice[] | null = null;
  private cachedAt = 0;
  private inflight: Promise<CastDevice[]> | null = null;
  private readonly now: () => number;
  private readonly cacheMs: number;
  private readonly mdns: () => Promise<MdnsDevice[]>;
  private readonly probe: NonNullable<DiscoveryOptions['probe']>;
  private readonly lanIp: string | null;
  private readonly scan: boolean;
  private readonly configured: string | null;

  constructor(env: Record<string, string | undefined> = process.env, options: DiscoveryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.cacheMs = options.cacheMs ?? 45_000;
    this.mdns = options.mdns ?? (() => queryMdns());
    this.probe = options.probe ?? probeEureka;
    this.configured = options.configuredDevices ?? env.NEMESIS_CAST_DEVICES ?? null;
    this.lanIp = options.lanIp !== undefined
      ? options.lanIp
      : (ipv4In(env.NEMESIS_LAN_IP) || ipv4In(env.NEMESIS_LAN_URL) || ipv4In(env.PUBLIC_BASE_URL) || ipv4In(env.CAST_BASE_URL) || localLanIp());
    this.scan = options.scanSubnet ?? (env.NEMESIS_CAST_SCAN !== '0');
  }

  async list(refresh = false): Promise<CastDevice[]> {
    if (!refresh && this.cache && this.now() - this.cachedAt < this.cacheMs) return this.cache;
    if (this.inflight) return this.inflight;
    this.inflight = this.discover()
      .then(devices => {
        this.cache = devices;
        this.cachedAt = this.now();
        return devices;
      })
      .finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async discover(): Promise<CastDevice[]> {
    const byKey = new Map<string, CastDevice>();
    const add = (device: CastDevice) => {
      if (!device.host) return;
      const key = device.id || device.host;
      const existing = byKey.get(key) || [...byKey.values()].find(d => d.host === device.host);
      if (!existing) byKey.set(key, device);
      else if (existing.name === existing.host && device.name !== device.host) existing.name = device.name;
    };
    const tasks: Promise<unknown>[] = [
      this.mdns().then(items => { for (const item of items) add({ ...item }); }).catch(() => undefined),
    ];
    if (this.scan && this.lanIp) {
      tasks.push(scanSubnet(this.lanIp, this.probe).then(items => { for (const item of items) add(item); }).catch(() => undefined));
    }
    const manual = parseConfiguredDevices(this.configured);
    if (manual.length) {
      tasks.push((async () => {
        for (const item of manual) {
          const info = await this.probe(item.host, 8008, 800).catch(() => null);
          add({
            id: info?.id || `manual:${item.host}`,
            name: item.name || info?.name || item.host,
            model: info?.model || 'Google Cast',
            host: item.host,
            port: item.port,
          });
        }
      })().catch(() => undefined));
    }
    await Promise.all(tasks);
    return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.host.localeCompare(b.host));
  }

  async find(selector: string | undefined, refresh = false): Promise<CastDevice | undefined> {
    const devices = await this.list(refresh);
    if (!selector || !selector.trim()) return devices[0];
    const needle = selector.trim().toLowerCase();
    return devices.find(d => d.id.toLowerCase() === needle)
      || devices.find(d => d.name.toLowerCase() === needle)
      || devices.find(d => d.host === needle)
      || devices.find(d => d.name.toLowerCase().includes(needle));
  }
}

export { devicesFromRecords };
