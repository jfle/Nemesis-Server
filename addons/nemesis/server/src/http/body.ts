import type { AppContext } from './context.js';
import { badRequest, payloadTooLarge } from '../util/errors.js';
import type { JsonObject } from '../util/validate.js';
import { isObject } from '../util/validate.js';

/**
 * Reads a JSON object body with an explicit size cap. Both the declared
 * Content-Length and the actual body are checked, because Content-Length can
 * be absent or lie.
 */
export async function readJsonBody(c: AppContext, maxBytes: number): Promise<JsonObject> {
  const declared = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw payloadTooLarge(`Request body exceeds ${maxBytes} bytes`);
  }

  let raw: string;
  try {
    raw = await c.req.text();
  } catch {
    throw badRequest('Request body could not be read');
  }

  if (raw.length > maxBytes) throw payloadTooLarge(`Request body exceeds ${maxBytes} bytes`);
  if (raw.trim().length === 0) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
  if (!isObject(parsed)) throw badRequest('Request body must be a JSON object');
  return parsed;
}

export function optionalQuery(c: AppContext, name: string): string | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function booleanQuery(c: AppContext, name: string): boolean | undefined {
  const raw = optionalQuery(c, name);
  if (raw === undefined) return undefined;
  if (['1', 'true', 'yes', 'on'].includes(raw.toLowerCase())) return true;
  if (['0', 'false', 'no', 'off'].includes(raw.toLowerCase())) return false;
  throw badRequest(`${name} must be a boolean`);
}
