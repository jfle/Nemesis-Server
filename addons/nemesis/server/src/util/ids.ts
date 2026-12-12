import { bytesToBase64Url } from './base64.js';

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomHex(byteLength = 16): string {
  let output = '';
  for (const byte of randomBytes(byteLength)) {
    output += byte.toString(16).padStart(2, '0');
  }
  return output;
}

/** Stable, readable identifiers such as `prf_9f2c…`. */
export function randomId(prefix: string, byteLength = 12): string {
  return `${prefix}_${randomHex(byteLength)}`;
}

/** Opaque high-entropy token used where hashing happens at rest. */
export function randomToken(byteLength = 32): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

// Unambiguous alphabet: no 0/O, 1/I/L, so a user can retype the code.
const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Human-facing device pairing code, e.g. `K7QD-4M2X`. */
export function generateUserCode(): string {
  const bytes = randomBytes(8);
  let code = '';
  for (const byte of bytes) {
    code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalizeUserCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  let output = '';
  for (const byte of new Uint8Array(digest)) {
    output += byte.toString(16).padStart(2, '0');
  }
  return output;
}

/** Constant-time comparison for equal-length hex digests. */
export function timingSafeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}
