export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function addSeconds(iso: string, seconds: number): string {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}

export function addDays(iso: string, days: number): string {
  return addSeconds(iso, days * 24 * 60 * 60);
}

export function isPast(iso: string, now: string = nowIso()): boolean {
  return Date.parse(iso) <= Date.parse(now);
}

export function unixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

export function secondsBetween(laterIso: string, earlierIso: string): number {
  return Math.max(0, (Date.parse(laterIso) - Date.parse(earlierIso)) / 1000);
}

/** Accepts an ISO timestamp or epoch milliseconds and always returns ISO-8601 UTC. */
export function toIso(value: string | number | Date): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid timestamp: ${value}`);
  }
  return new Date(parsed).toISOString();
}

export function isIsoTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}
