/**
 * Minimal Google Cast v2 wire protocol: the CastMessage protobuf frame and
 * the 4-byte length prefix used on a Cast TLS channel (port 8009).
 */
export interface CastMessage {
  sourceId: string;
  destinationId: string;
  namespace: string;
  payloadUtf8: string;
}

export const CAST_PROTOCOL_VERSION = 0;

export function encodeVarint(value: number): Buffer {
  if (!Number.isInteger(value) || value < 0) throw new Error('Invalid varint');
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function readVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift < 53) {
    const byte = buf[pos++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: pos };
    shift += 7;
  }
  throw new Error('Truncated varint');
}

function stringField(field: number, value: string): Buffer {
  const data = Buffer.from(value, 'utf8');
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(data.length), data]);
}

function varintField(field: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

/** Serializes one CastMessage protobuf (payload type STRING). */
export function encodeCastMessage(message: CastMessage): Buffer {
  return Buffer.concat([
    varintField(1, CAST_PROTOCOL_VERSION),
    stringField(2, message.sourceId),
    stringField(3, message.destinationId),
    stringField(4, message.namespace),
    varintField(5, 0),
    stringField(6, message.payloadUtf8),
  ]);
}

/** Parses one CastMessage protobuf. Unknown fields are skipped. */
export function decodeCastMessage(data: Buffer): CastMessage {
  const result: CastMessage = { sourceId: '', destinationId: '', namespace: '', payloadUtf8: '' };
  let offset = 0;
  while (offset < data.length) {
    const tag = readVarint(data, offset);
    offset = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (wire === 0) {
      const value = readVarint(data, offset);
      offset = value.next;
    } else if (wire === 2) {
      const length = readVarint(data, offset);
      offset = length.next;
      const end = offset + length.value;
      if (end > data.length) throw new Error('Truncated protobuf field');
      const value = data.subarray(offset, end);
      offset = end;
      if (field === 2) result.sourceId = value.toString('utf8');
      else if (field === 3) result.destinationId = value.toString('utf8');
      else if (field === 4) result.namespace = value.toString('utf8');
      else if (field === 6) result.payloadUtf8 = value.toString('utf8');
    } else if (wire === 1) {
      offset += 8;
    } else if (wire === 5) {
      offset += 4;
    } else {
      throw new Error('Unsupported protobuf wire type');
    }
    if (offset > data.length) throw new Error('Truncated protobuf');
  }
  return result;
}

/** Adds the 4-byte big-endian frame length used by the Cast channel. */
export function frameCastMessage(message: CastMessage): Buffer {
  const body = encodeCastMessage(message);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Splits complete length-prefixed frames out of a receive buffer. */
export function unframeCastMessages(buffer: Buffer): { messages: CastMessage[]; rest: Buffer } {
  const messages: CastMessage[] = [];
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32BE(offset);
    if (length > 4 * 1024 * 1024) throw new Error('Cast frame too large');
    if (buffer.length - offset - 4 < length) break;
    const body = buffer.subarray(offset + 4, offset + 4 + length);
    messages.push(decodeCastMessage(body));
    offset += 4 + length;
  }
  return { messages, rest: offset === 0 ? buffer : buffer.subarray(offset) };
}
