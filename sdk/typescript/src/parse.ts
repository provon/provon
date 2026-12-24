import { ProvonError } from './errors.js';
import { isRecord } from './json.js';

export function invalidResponse(message: string): ProvonError {
  return new ProvonError(`Provon returned an invalid response: ${message}.`, {
    code: 'invalid_response',
  });
}

export function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse(`${path} must be an object`);
  return value;
}

export function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw invalidResponse(`${path} must be a string`);
  return value;
}

export function expectNullableString(value: unknown, path: string): string | null {
  if (value === null) return null;
  return expectString(value, path);
}

export function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw invalidResponse(`${path} must be a boolean`);
  return value;
}

export function expectFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidResponse(`${path} must be a finite number`);
  }
  return value;
}

export function expectNullableNumber(value: unknown, path: string): number | null {
  if (value === null) return null;
  return expectFiniteNumber(value, path);
}

export function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw invalidResponse(`${path} must be an array`);
  return value;
}

export function expectStringArray(value: unknown, path: string): string[] {
  const items = expectArray(value, path);
  return items.map((item, index) => expectString(item, `${path}[${index}]`));
}

export function expectRecordArray(value: unknown, path: string): Array<Record<string, unknown>> {
  const items = expectArray(value, path);
  return items.map((item, index) => expectRecord(item, `${path}[${index}]`));
}

export function expectEnum<const T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw invalidResponse(`${path} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

export function optionalString(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  return expectString(value, `${path}.${key}`);
}

export function optionalNullableString(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string | null | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  return expectNullableString(value, `${path}.${key}`);
}

export function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
  path: string,
): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  return expectBoolean(value, `${path}.${key}`);
}

export function optionalFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  return expectFiniteNumber(value, `${path}.${key}`);
}

export function optionalEnum<const T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T | undefined {
  if (value === undefined) return undefined;
  return expectEnum(value, allowed, path);
}

export function parsePagination(
  value: unknown,
  path: string,
): { limit: number; nextCursor: string | null } {
  const raw = expectRecord(value, path);
  return {
    limit: expectFiniteNumber(raw.limit, `${path}.limit`),
    nextCursor: expectNullableString(raw.nextCursor, `${path}.nextCursor`),
  };
}
