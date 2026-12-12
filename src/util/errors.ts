/**
 * HTTP-shaped errors. Anything thrown that is an HttpError is rendered as
 * `{ error: { code, message, details? } }` with the matching status code.
 */

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, details?: unknown): HttpError {
  return new HttpError(400, 'bad_request', message, details);
}

export function unauthorized(message = 'Authentication required', details?: unknown): HttpError {
  return new HttpError(401, 'unauthorized', message, details);
}

export function forbidden(message = 'Not allowed', details?: unknown): HttpError {
  return new HttpError(403, 'forbidden', message, details);
}

export function notFound(message = 'Not found', details?: unknown): HttpError {
  return new HttpError(404, 'not_found', message, details);
}

export function conflict(message: string, details?: unknown): HttpError {
  return new HttpError(409, 'conflict', message, details);
}

export function gone(message = 'Gone', details?: unknown): HttpError {
  return new HttpError(410, 'gone', message, details);
}

export function payloadTooLarge(message = 'Request body too large', details?: unknown): HttpError {
  return new HttpError(413, 'payload_too_large', message, details);
}

export function unsupportedMediaType(message = 'Unsupported media type', details?: unknown): HttpError {
  return new HttpError(415, 'unsupported_media_type', message, details);
}

export function tooManyRequests(message = 'Too many requests', details?: unknown): HttpError {
  return new HttpError(429, 'too_many_requests', message, details);
}

export function internalError(message = 'Unexpected server error', details?: unknown): HttpError {
  return new HttpError(500, 'internal_error', message, details);
}

export function notImplemented(message = 'Not implemented', details?: unknown): HttpError {
  return new HttpError(501, 'not_implemented', message, details);
}

export function serviceUnavailable(message = 'Service unavailable', details?: unknown): HttpError {
  return new HttpError(503, 'service_unavailable', message, details);
}

export function badGateway(message = 'Upstream service error', details?: unknown): HttpError {
  return new HttpError(502, 'bad_gateway', message, details);
}
