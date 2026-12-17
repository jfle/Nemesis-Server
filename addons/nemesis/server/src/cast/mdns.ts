/** Tiny mDNS (DNS-SD) responder client for discovering Google Cast devices on the LAN. */
import { createSocket } from 'node:dgram';

export interface DnsRecord {
  name: string;
  type: 'PTR' | 'SRV' | 'TXT' | 'A' | 'AAAA' | 'OTHER';
  target?: string;
  port?: number;
  address?: string;
  txt?: Record<string, string>;
}

export interface MdnsDevice {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
}

const CAST_SERVICE = '_googlecast._tcp.local';

function normalizeName(name: string): string {
  return name.replace(/\.$/, '').toLowerCase();
}

function readName(buf: Buffer, start: number): { name: string; next: number } {
  let offset = start;
  let next = start;
  let jumped = false;
  const labels: string[] = [];
  let hops = 0;
  while (offset < buf.length && hops++ < 64) {
    const length = buf[offset]!;
    if (length === 0) {
      offset += 1;
      if (!jumped) next = offset;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) break;
      const pointer = ((length & 0x3f) << 8) | buf[offset + 1]!;
      if (!jumped) next = offset + 2;
      jumped = true;
      offset = pointer;
      continue;
    }
    if (offset + 1 + length > buf.length) throw new Error('Truncated DNS name');
    labels.push(buf.subarray(offset + 1, offset + 1 + length).toString('utf8'));
    offset += 1 + length;
    if (!jumped) next = offset;
  }
  return { name: labels.join('.'), next };
}

/** Parses a DNS response packet containing mDNS resource records. */
export function parseDnsResponse(buf: Buffer): DnsRecord[] {
  if (buf.length < 12) return [];
  const questions = buf.readUInt16BE(4);
  const answers = buf.readUInt16BE(6);
  const authority = buf.readUInt16BE(8);
  const additional = buf.readUInt16BE(10);
  let offset = 12;
  for (let i = 0; i < questions; i++) {
    const name = readName(buf, offset);
    offset = name.next + 4;
    if (offset > buf.length) return [];
  }
  const records: DnsRecord[] = [];
  const total = answers + authority + additional;
  for (let i = 0; i < total; i++) {
    if (offset >= buf.length) break;
    let recordName: string;
    let next: number;
    try {
      const parsed = readName(buf, offset);
      recordName = parsed.name;
      next = parsed.next;
    } catch {
      break;
    }
    if (next + 10 > buf.length) break;
    const type = buf.readUInt16BE(next);
    const klass = buf.readUInt16BE(next + 2);
    const rdlength = buf.readUInt16BE(next + 8);
    const rdata = next + 10;
    if (rdata + rdlength > buf.length) break;
    const cacheFlush = (klass & 0x8000) !== 0;
    void cacheFlush;
    try {
      if (type === 12) {
        const target = readName(buf, rdata);
        records.push({ name: recordName, type: 'PTR', target: target.name });
      } else if (type === 33 && rdlength >= 6) {
        const port = buf.readUInt16BE(rdata + 4);
        const target = readName(buf, rdata + 6);
        records.push({ name: recordName, type: 'SRV', port, target: target.name });
      } else if (type === 16) {
        const txt: Record<string, string> = {};
        let pos = rdata;
        const end = rdata + rdlength;
        while (pos < end) {
          const len = buf[pos++]!;
          if (pos + len > end) break;
          const entry = buf.subarray(pos, pos + len).toString('utf8');
          pos += len;
          const eq = entry.indexOf('=');
          if (eq > 0) txt[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1);
        }
        records.push({ name: recordName, type: 'TXT', txt });
      } else if (type === 1 && rdlength === 4) {
        records.push({
          name: recordName,
          type: 'A',
          address: `${buf[rdata]}.${buf[rdata + 1]}.${buf[rdata + 2]}.${buf[rdata + 3]}`,
        });
      } else if (type === 28 && rdlength === 16) {
        records.push({ name: recordName, type: 'AAAA' });
      } else {
        records.push({ name: recordName, type: 'OTHER' });
      }
    } catch {
      // Skip malformed records; other records in the packet may still be usable.
    }
    offset = rdata + rdlength;
  }
  return records;
}

/** Collects Google Cast devices from parsed mDNS records. */
export function devicesFromRecords(records: DnsRecord[]): MdnsDevice[] {
  const instances = new Map<string, { instance: string; target?: string; port?: number; txt: Record<string, string> }>();
  const addresses = new Map<string, string>();
  const entry = (name: string) => {
    const key = normalizeName(name);
    let value = instances.get(key);
    if (!value) {
      value = { instance: name.replace(/\.$/, ''), txt: {} };
      instances.set(key, value);
    }
    return value;
  };
  for (const record of records) {
    const name = normalizeName(record.name);
    if (record.type === 'PTR' && record.target) {
      const target = normalizeName(record.target);
      if (name === CAST_SERVICE && target.endsWith('.' + CAST_SERVICE)) {
        entry(record.target);
      }
    } else if (record.type === 'SRV' && name.endsWith('.' + CAST_SERVICE) && name !== CAST_SERVICE) {
      const item = entry(record.name);
      item.target = record.target;
      item.port = record.port;
    } else if (record.type === 'TXT' && name.endsWith('.' + CAST_SERVICE) && name !== CAST_SERVICE) {
      entry(record.name).txt = record.txt ?? {};
    } else if (record.type === 'A' && record.address) {
      addresses.set(name, record.address);
    }
  }
  const devices: MdnsDevice[] = [];
  const seen = new Set<string>();
  for (const item of instances.values()) {
    const host = item.target ? addresses.get(normalizeName(item.target)) : undefined;
    if (!host) continue;
    const id = item.txt.id || item.txt.deviceid || host;
    if (seen.has(id)) continue;
    seen.add(id);
    devices.push({
      id,
      name: item.txt.fn || item.instance.split('.')[0] || host,
      model: item.txt.md || 'Google Cast',
      host,
      port: item.port || 8009,
    });
  }
  return devices;
}

/** Sends an mDNS PTR query for _googlecast._tcp.local and parses replies. */
export async function queryMdns(timeoutMs = 1400): Promise<MdnsDevice[]> {
  const records: DnsRecord[] = [];
  await new Promise<void>((resolve) => {
    let done = false;
    let socket: ReturnType<typeof createSocket> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve();
    };
    const buildQuery = (unicast: boolean) => {
      const labels = CAST_SERVICE.split('.');
      const parts: Buffer[] = [];
      const header = Buffer.alloc(12);
      header.writeUInt16BE(1, 4); // one question
      parts.push(header);
      for (const label of labels) {
        const bytes = Buffer.from(label, 'utf8');
        parts.push(Buffer.from([bytes.length]), bytes);
      }
      parts.push(Buffer.from([0]));
      const tail = Buffer.alloc(4);
      tail.writeUInt16BE(12, 0); // PTR
      tail.writeUInt16BE(unicast ? 0x8001 : 0x0001, 2); // IN (+ QU bit for unicast reply)
      parts.push(tail);
      return Buffer.concat(parts);
    };
    const start = (bindPort: number, unicast: boolean) => {
      const sock = createSocket({ type: 'udp4', reuseAddr: true });
      socket = sock;
      let sent = false;
      sock.on('message', (message) => {
        try { records.push(...parseDnsResponse(message)); } catch { /* ignore malformed */ }
      });
      sock.on('error', () => {
        if (sent) finish();
        else {
          try { sock.close(); } catch { /* ignore */ }
          if (bindPort !== 0) start(0, true);
          else finish();
        }
      });
      sock.bind(bindPort, '0.0.0.0', () => {
        sent = true;
        try { sock.setBroadcast(false); } catch { /* optional */ }
        if (bindPort === 5353) {
          try { sock.addMembership('224.0.0.251'); } catch { /* multicast may be unavailable */ }
        }
        const packet = buildQuery(unicast);
        const send = (port: number) => sock.send(packet, port, '224.0.0.251', () => { /* ignore send errors */ });
        send(5353);
        // A second query catches devices that were busy with the first.
        const second = setTimeout(() => { if (!done) send(5353); }, 350);
        second.unref?.();
      });
    };
    timer = setTimeout(finish, timeoutMs);
    start(5353, false);
  });
  return devicesFromRecords(records);
}
