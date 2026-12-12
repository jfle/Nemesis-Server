import { badRequest } from './errors.js';

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asObject(value: unknown, label = 'body'): JsonObject {
  if (!isObject(value)) throw badRequest(`${label} must be a JSON object`);
  return value;
}

export interface StringOptions {
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  trim?: boolean;
  pattern?: RegExp;
}

export function readString(source: JsonObject, key: string, options: StringOptions = {}): string {
  const { required = false, minLength = 0, maxLength = 512, trim = true, pattern } = options;
  const raw = source[key];
  if (raw === undefined || raw === null) {
    if (required) throw badRequest(`${key} is required`);
    return '';
  }
  if (typeof raw !== 'string') throw badRequest(`${key} must be a string`);
  const value = trim ? raw.trim() : raw;
  if (value.length === 0 && !required) return value;
  if (value.length < minLength) throw badRequest(`${key} must be at least ${minLength} characters`);
  if (value.length > maxLength) throw badRequest(`${key} must be at most ${maxLength} characters`);
  if (pattern && !pattern.test(value)) throw badRequest(`${key} has an invalid format`);
  return value;
}

export function optionalString(source: JsonObject, key: string, options: Omit<StringOptions, 'required'> = {}): string | undefined {
  if (source[key] === undefined || source[key] === null) return undefined;
  return readString(source, key, { ...options, required: false });
}

export function requiredString(source: JsonObject, key: string, options: Omit<StringOptions, 'required'> = {}): string {
  return readString(source, key, { ...options, required: true, minLength: options.minLength ?? 1 });
}

export interface NumberOptions {
  min?: number;
  max?: number;
  integer?: boolean;
}

function readNumberValue(source: JsonObject, key: string, options: NumberOptions): number {
  const raw = source[key];
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw badRequest(`${key} must be a number`);
  }
  if (options.integer && !Number.isInteger(value)) throw badRequest(`${key} must be an integer`);
  if (options.min !== undefined && value < options.min) throw badRequest(`${key} must be >= ${options.min}`);
  if (options.max !== undefined && value > options.max) throw badRequest(`${key} must be <= ${options.max}`);
  return value;
}

export function requiredNumber(source: JsonObject, key: string, options: NumberOptions = {}): number {
  if (source[key] === undefined || source[key] === null) throw badRequest(`${key} is required`);
  return readNumberValue(source, key, options);
}

export function optionalNumber(source: JsonObject, key: string, options: NumberOptions = {}): number | undefined {
  if (source[key] === undefined || source[key] === null) return undefined;
  return readNumberValue(source, key, options);
}

export function optionalBoolean(source: JsonObject, key: string): boolean | undefined {
  const raw = source[key];
  if (raw === undefined || raw === null) return undefined;
  return coerceBoolean(raw, key);
}

export function requiredBoolean(source: JsonObject, key: string): boolean {
  if (source[key] === undefined || source[key] === null) throw badRequest(`${key} is required`);
  return coerceBoolean(source[key], key);
}

export function coerceBoolean(value: unknown, label = 'value'): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
  }
  throw badRequest(`${label} must be a boolean`);
}

export function requiredEnum<T extends string>(source: JsonObject, key: string, allowed: readonly T[]): T {
  const value = requiredString(source, key, { maxLength: 64 });
  if (!allowed.includes(value as T)) {
    throw badRequest(`${key} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

export function optionalEnum<T extends string>(source: JsonObject, key: string, allowed: readonly T[]): T | undefined {
  if (source[key] === undefined || source[key] === null) return undefined;
  return requiredEnum(source, key, allowed);
}

/** Reads a positive integer from a query string with a default. */
export function queryInt(value: string | undefined, fallback: number, options: { min?: number; max?: number } = {}): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw badRequest('Query parameter must be an integer');
  if (options.min !== undefined && parsed < options.min) throw badRequest(`Query parameter must be >= ${options.min}`);
  if (options.max !== undefined) return Math.min(parsed, options.max);
  return parsed;
}
