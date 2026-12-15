import type { MiddlewareHandler } from 'hono';
import type { AppContext, AppEnv } from './context.js';
import { SUPERVISOR_INGRESS_IP } from './ingress.js';

export interface RateLimitDecision {
  allowed: boolean;
  /** Requests left in the current window. */
  remaining: number;
  /** Seconds until the window resets; 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter. Deliberately small and dependency-free so the same
 * code runs on Node and in a Worker.
 *
 * The state is per process/isolate: it is a guard against runaway clients and
 * credential stuffing, not a distributed quota. On Cloudflare each isolate (and
 * each colo) counts independently, so the effective ceiling is higher than the
 * configured limit.
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number = 60_000,
    /** Upper bound on tracked keys; expired entries are pruned first. */
    private readonly maxKeys: number = 10_000,
  ) {
    if (limit < 1) throw new Error('rate limit must be at least 1');
  }

  consume(key: string, now: number = Date.now()): RateLimitDecision {
    let bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      if (this.buckets.size >= this.maxKeys) this.prune(now);
      bucket = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    if (bucket.count > this.limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    return { allowed: true, remaining: this.limit - bucket.count, retryAfterSeconds: 0 };
  }

  /** True when `key` has used its whole budget in the current window (does not count). */
  exhausted(key: string, now: number = Date.now()): RateLimitDecision {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now || bucket.count < this.limit) {
      return { allowed: true, remaining: this.limit - (bucket && bucket.resetAt > now ? bucket.count : 0), retryAfterSeconds: 0 };
    }
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }

  /** Drops expired buckets, then the oldest ones if still over the cap. */
  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    if (this.buckets.size < this.maxKeys) return;
    const overflow = this.buckets.size - this.maxKeys + 1;
    let removed = 0;
    for (const key of this.buckets.keys()) {
      this.buckets.delete(key);
      if (++removed >= overflow) break;
    }
  }
}

/**
 * Best-effort client address.
 *
 * `cf-connecting-ip` is set by Cloudflare's edge and cannot be spoofed by the
 * client on Workers. Behind a reverse proxy (Caddy, Fly) set TRUST_PROXY=1 to
 * use the first `X-Forwarded-For` entry; otherwise every request would share
 * the proxy's address and one client could exhaust the bucket for everyone.
 */
export function clientAddress(c: AppContext, trustProxy: boolean): string {
  const cfAddress = c.req.header('cf-connecting-ip');
  if (cfAddress) return cfAddress.trim();

  // Home Assistant ingress: every request reaches us from the Supervisor
  // proxy, so the socket address is the same for all users. Supervisor strips
  // any client-sent X-Remote-User-Id and sets its own, so it is trustworthy
  // only when the TCP peer really is that proxy. Count per Home Assistant
  // user instead of lumping everyone into one bucket.
  const peer = socketAddress(c);
  if (peer === SUPERVISOR_INGRESS_IP) {
    const userId = c.req.header('x-remote-user-id')?.trim();
    if (userId) return `ha-user:${userId}`;
  }

  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim();
      if (first) return first;
    }
    const real = c.req.header('x-real-ip');
    if (real) return real.trim();
  }

  return socketAddress(c) ?? 'unknown';
}

function socketAddress(c: AppContext): string | undefined {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const address = env?.incoming?.socket?.remoteAddress;
  return address?.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
}

export interface RateLimitOptions {
  limiter: FixedWindowRateLimiter;
  /** Namespace so two routes never share a bucket. */
  bucket: string;
  trustProxy: boolean;
}

/** Returns 429 with `Retry-After` instead of throwing, so the header survives. */
export function rateLimit(options: RateLimitOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = `${options.bucket}:${clientAddress(c, options.trustProxy)}`;
    const decision = options.limiter.consume(key);

    if (!decision.allowed) {
      return c.json(
        {
          error: {
            code: 'too_many_requests',
            message: 'Too many requests',
            details: { retryAfterSeconds: decision.retryAfterSeconds },
          },
          requestId: c.get('requestId'),
        },
        429,
        { 'Retry-After': String(decision.retryAfterSeconds) },
      );
    }

    c.header('x-ratelimit-remaining', String(decision.remaining));
    await next();
  };
}

function tooManyRequests(c: AppContext, retryAfterSeconds: number): Response {
  return c.json(
    {
      error: {
        code: 'too_many_requests',
        message: 'Too many requests',
        details: { retryAfterSeconds },
      },
      requestId: c.get('requestId'),
    },
    429,
    { 'Retry-After': String(retryAfterSeconds) },
  );
}

/**
 * Counts failed sign-ins (401 answers) per client address and refuses every
 * request from an address that used up its budget until the window resets.
 * Access tokens cannot be guessed, but this keeps a scanner on the public
 * port from hammering the database with bogus refresh tokens and device codes.
 */
export function authFailureLimit(options: RateLimitOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = `${options.bucket}:${clientAddress(c, options.trustProxy)}`;
    const state = options.limiter.exhausted(key);
    if (!state.allowed) return tooManyRequests(c, state.retryAfterSeconds);
    await next();
    if (c.res.status === 401) options.limiter.consume(key);
  };
}
