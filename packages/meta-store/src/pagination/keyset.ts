import { and, asc, desc, eq, gt, lt, or, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

/**
 * Keyset pagination over a `(timestamp, id)` pair.
 *
 * The ORDER BY and the "rows after the cursor" predicate have to agree on the
 * direction of *both* columns, or a page silently skips rows whenever several
 * share one timestamp. Keeping them in one place is what makes that agreement
 * structural: callers ask for an ordering and get the matching predicate, and
 * cannot pair a descending sort with an ascending tiebreaker by hand.
 *
 * Both columns sort in the same direction, so a `(… , timestamp, id)` index
 * satisfies the ORDER BY outright and SQLite needs no temporary B-tree.
 */
export interface KeysetCursor {
  timestamp: number;
  id: string;
}

export type KeysetDirection = 'newest_first' | 'oldest_first';

export class KeysetPage {
  constructor(
    private readonly timestampColumn: SQLiteColumn,
    private readonly idColumn: SQLiteColumn,
    private readonly direction: KeysetDirection = 'newest_first',
  ) {}

  /** ORDER BY terms; spread into `.orderBy(...)`. */
  orderBy(): SQL[] {
    const sort = this.direction === 'newest_first' ? desc : asc;
    return [sort(this.timestampColumn), sort(this.idColumn)];
  }

  /** Restricts the query to the rows that follow `cursor` in this ordering. */
  after(cursor: KeysetCursor): SQL {
    const beyond = this.direction === 'newest_first' ? lt : gt;
    return or(
      beyond(this.timestampColumn, cursor.timestamp),
      and(eq(this.timestampColumn, cursor.timestamp), beyond(this.idColumn, cursor.id)),
    )!;
  }
}

/** Parses a `${timestamp}:${id}` token, rejecting malformed input as "no cursor". */
export function decodeKeysetCursor(cursor: string | undefined): KeysetCursor | null {
  if (!cursor) return null;
  const separatorIndex = cursor.indexOf(':');
  if (separatorIndex === -1) return null;
  const timestamp = Number(cursor.slice(0, separatorIndex));
  const id = cursor.slice(separatorIndex + 1);
  if (!Number.isFinite(timestamp) || !id) return null;
  return { timestamp, id };
}

export function encodeKeysetCursor(cursor: KeysetCursor): string {
  return `${cursor.timestamp}:${cursor.id}`;
}
