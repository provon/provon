import { sql, type SQL } from 'drizzle-orm';
import type { CompiledSqlQuery } from '../sql/query-executor.js';

const DEFAULT_LIMIT = 100;
export const DEFAULT_DUCKDB_APPEND_CHUNK_ROWS = 1_000;
export {
  assertEventDateString,
  eventDateFromMs,
  eventDateRangeFromMs,
  isEventDateString,
  normalizeEventDate,
  normalizeEventDateRange,
} from './event-date.js';
export type { EventDateRange, EventDateRangeInput, EventDateString } from './event-date.js';

export function duckDbIdentifierName(name: string): string {
  const parts = name.split('.');
  if (parts.length === 0 || parts.some((part) => !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(part))) {
    throw new Error(`Invalid DuckDB identifier: ${name}`);
  }
  return parts.map((part) => `"${part}"`).join('.');
}

export function duckDbIdentifier(name: string): SQL {
  return sql.raw(duckDbIdentifierName(name));
}

export async function executeDuckDbInsertOrReplaceInChunks(
  execute: (query: CompiledSqlQuery) => Promise<void>,
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
  chunkRows = DEFAULT_DUCKDB_APPEND_CHUNK_ROWS,
): Promise<void> {
  if (rows.length === 0) return;
  const safeChunkRows = Math.max(1, Math.floor(chunkRows));
  for (let offset = 0; offset < rows.length; offset += safeChunkRows) {
    await execute(
      duckDbInsertOrReplaceQuery(table, columns, rows.slice(offset, offset + safeChunkRows)),
    );
  }
}

export function duckDbInsertOrReplaceQuery(
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): CompiledSqlQuery {
  return duckDbInsertQuery('INSERT OR REPLACE', table, columns, rows);
}

export async function executeDuckDbInsertOrIgnoreInChunks(
  execute: (query: CompiledSqlQuery) => Promise<void>,
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
  chunkRows = DEFAULT_DUCKDB_APPEND_CHUNK_ROWS,
): Promise<void> {
  if (rows.length === 0) return;
  const safeChunkRows = Math.max(1, Math.floor(chunkRows));
  for (let offset = 0; offset < rows.length; offset += safeChunkRows) {
    await execute(
      duckDbInsertOrIgnoreQuery(table, columns, rows.slice(offset, offset + safeChunkRows)),
    );
  }
}

export function duckDbInsertOrIgnoreQuery(
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): CompiledSqlQuery {
  return duckDbInsertQuery('INSERT OR IGNORE', table, columns, rows);
}

function duckDbInsertQuery(
  verb: 'INSERT OR REPLACE' | 'INSERT OR IGNORE',
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): CompiledSqlQuery {
  if (rows.length === 0) return { sql: '', params: [] };
  const columnNames = columns.map((column) => duckDbIdentifierName(column)).join(', ');
  let paramIndex = 1;
  const placeholders = rows
    .map(() => `(${columns.map(() => `$${paramIndex++}`).join(', ')})`)
    .join(', ');
  const params = rows.flatMap((row) => columns.map((column) => row[column]));
  return {
    sql: `${verb} INTO ${duckDbIdentifierName(table)} (${columnNames}) VALUES ${placeholders}`,
    params,
  };
}

export function duckDbContains(column: string, search: string): SQL {
  return sql`contains(lower(coalesce(${duckDbIdentifier(column)}, '')), lower(${search}))`;
}

export function clampLimit(limit: number | undefined): number {
  return Math.max(0, Math.floor(limit ?? DEFAULT_LIMIT));
}

export function safeJson(v: unknown, fallback: unknown): unknown {
  if (typeof v !== 'string') return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function nullableString(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

export function nullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function numberCol(row: Record<string, unknown>, key: string): number {
  return nullableNumber(row[key]) ?? 0;
}

export function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return stringArrayItems(value);
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? stringArrayItems(parsed) : [];
  } catch {
    return [];
  }
}

function stringArrayItems(value: readonly unknown[]): string[] {
  return value.map((item) => nullableString(item)).filter((item): item is string => item !== null);
}

export function preview(value: unknown, maxChars: number): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return truncate(text, maxChars);
}

export function truncate(value: string, maxChars: number): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value;
}
