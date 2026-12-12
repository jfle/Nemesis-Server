import { base64UrlToBytes, base64UrlToText, bytesToBase64Url, textToBase64Url } from './base64.js';
import { unauthorized } from './errors.js';

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: string;
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split('.');
  if (parts.length !== 3) throw unauthorized('Malformed token');
  const [headerPart, payloadPart, signature] = parts;
  if (!headerPart || !payloadPart || !signature) throw unauthorized('Malformed token');

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(base64UrlToText(headerPart));
    payload = JSON.parse(base64UrlToText(payloadPart));
  } catch {
    throw unauthorized('Malformed token');
  }

  if (!isRecord(header) || !isRecord(payload)) throw unauthorized('Malformed token');
  return { header, payload, signingInput: `${headerPart}.${payloadPart}`, signature };
}

export async function signHs256(
  payload: Record<string, unknown>,
  secret: string,
  header: Record<string, unknown> = {},
): Promise<string> {
  const encodedHeader = textToBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT', ...header }));
  const encodedPayload = textToBase64Url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput)));
  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

export async function verifyHs256(token: string, secret: string): Promise<Record<string, unknown>> {
  const decoded = decodeJwt(token);
  if (decoded.header.alg !== 'HS256') throw unauthorized('Unsupported token algorithm');

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  if (bytesToBase64Url(base64UrlToBytes(decoded.signature)) !== decoded.signature) throw unauthorized('Invalid token signature');
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    base64UrlToBytes(decoded.signature),
    new TextEncoder().encode(decoded.signingInput),
  );
  if (!valid) throw unauthorized('Invalid token signature');

  const exp = decoded.payload.exp;
  if (typeof exp === 'number' && exp * 1000 <= Date.now()) {
    throw unauthorized('Token expired', { code: 'token_expired' });
  }
  return decoded.payload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
