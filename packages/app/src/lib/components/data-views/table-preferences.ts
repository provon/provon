import { browser } from '$app/environment';
import type { ColumnSpec, RowHeight } from './types';

const STORAGE_PREFIX = 'provon:entity-table-preferences:';
const STORAGE_VERSION = 1;

type ColumnSizingState = Record<string, number>;

interface EntityTablePreferences {
  visibleColumnIds: string[];
  columnOrderIds: string[];
  columnSizing: ColumnSizingState;
  rowHeight: RowHeight;
}

interface StoredEntityTablePreferences {
  version: typeof STORAGE_VERSION;
  visibleColumnIds?: unknown;
  columnOrderIds?: unknown;
  columnSizing?: unknown;
  rowHeight?: unknown;
}

const rowHeights = new Set<RowHeight>(['small', 'medium', 'large', 'xlarge']);

function storageKey(tablePreferencesKey: string): string {
  return `${STORAGE_PREFIX}${tablePreferencesKey}`;
}

function isRowHeight(value: unknown): value is RowHeight {
  return typeof value === 'string' && rowHeights.has(value as RowHeight);
}

function parseStoredPreferences(raw: string | null): StoredEntityTablePreferences | null {
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Partial<StoredEntityTablePreferences>;
    if (candidate.version !== STORAGE_VERSION) return null;
    return candidate as StoredEntityTablePreferences;
  } catch {
    return null;
  }
}

function sanitizeVisibleColumnIds(value: unknown, allowedColumnIds: Set<string>): string[] | null {
  if (!Array.isArray(value)) return null;

  const seen = new Set<string>();
  const visibleColumnIds = value.filter((columnId): columnId is string => {
    if (typeof columnId !== 'string') return false;
    if (!allowedColumnIds.has(columnId) || seen.has(columnId)) return false;
    seen.add(columnId);
    return true;
  });

  return visibleColumnIds.length > 0 ? visibleColumnIds : null;
}

/**
 * Reconciles a stored column order with the declared columns.
 *
 * Columns the user has not seen yet are inserted at their declared position
 * (after the nearest preceding declared column that is already ordered), not
 * appended to the end, so a newly declared column shows up next to its
 * neighbors even when preferences predate it.
 */
export function reconcileColumnOrderIds(
  value: unknown,
  columns: { id: string }[],
): string[] | null {
  if (!Array.isArray(value)) return null;

  const allowedColumnIds = new Set(columns.map((column) => column.id));
  const seen = new Set<string>();
  const orderedColumnIds = value.filter((columnId): columnId is string => {
    if (typeof columnId !== 'string') return false;
    if (!allowedColumnIds.has(columnId) || seen.has(columnId)) return false;
    seen.add(columnId);
    return true;
  });

  for (let index = 0; index < columns.length; index += 1) {
    const columnId = columns[index]!.id;
    if (seen.has(columnId)) continue;

    let insertAt = orderedColumnIds.length;
    let anchored = false;
    for (let previousIndex = index - 1; previousIndex >= 0; previousIndex -= 1) {
      const anchorIndex = orderedColumnIds.indexOf(columns[previousIndex]!.id);
      if (anchorIndex >= 0) {
        insertAt = anchorIndex + 1;
        anchored = true;
        break;
      }
    }
    if (!anchored) {
      for (let nextIndex = index + 1; nextIndex < columns.length; nextIndex += 1) {
        const anchorIndex = orderedColumnIds.indexOf(columns[nextIndex]!.id);
        if (anchorIndex >= 0) {
          insertAt = anchorIndex;
          break;
        }
      }
    }

    orderedColumnIds.splice(insertAt, 0, columnId);
    seen.add(columnId);
  }

  return orderedColumnIds.length > 0 ? orderedColumnIds : null;
}

function sanitizeColumnSizing(
  value: unknown,
  allowedColumnIds: Set<string>,
): ColumnSizingState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const sizing: ColumnSizingState = {};
  for (const [columnId, size] of Object.entries(value)) {
    if (!allowedColumnIds.has(columnId) || typeof size !== 'number' || !Number.isFinite(size))
      continue;
    sizing[columnId] = size;
  }

  return Object.keys(sizing).length > 0 ? sizing : null;
}

export function loadEntityTablePreferences<Row>(
  tablePreferencesKey: string,
  columns: ColumnSpec<Row>[],
): Partial<EntityTablePreferences> | null {
  if (!browser) return null;

  const allowedColumnIds = new Set(columns.map((column) => column.id));
  const stored = parseStoredPreferences(
    window.localStorage.getItem(storageKey(tablePreferencesKey)),
  );
  if (!stored) return null;

  return {
    visibleColumnIds:
      sanitizeVisibleColumnIds(stored.visibleColumnIds, allowedColumnIds) ?? undefined,
    columnOrderIds: reconcileColumnOrderIds(stored.columnOrderIds, columns) ?? undefined,
    columnSizing: sanitizeColumnSizing(stored.columnSizing, allowedColumnIds) ?? undefined,
    rowHeight: isRowHeight(stored.rowHeight) ? stored.rowHeight : undefined,
  };
}

export function saveEntityTablePreferences<Row>(
  tablePreferencesKey: string,
  columns: ColumnSpec<Row>[],
  preferences: EntityTablePreferences,
): void {
  if (!browser) return;

  const allowedColumnIds = new Set(columns.map((column) => column.id));
  const visibleColumnIds =
    sanitizeVisibleColumnIds(preferences.visibleColumnIds, allowedColumnIds) ??
    columns.filter((column) => column.defaultVisible !== false).map((column) => column.id);
  const columnOrderIds =
    reconcileColumnOrderIds(preferences.columnOrderIds, columns) ??
    columns.map((column) => column.id);
  const columnSizing = sanitizeColumnSizing(preferences.columnSizing, allowedColumnIds) ?? {};

  window.localStorage.setItem(
    storageKey(tablePreferencesKey),
    JSON.stringify({
      version: STORAGE_VERSION,
      visibleColumnIds,
      columnOrderIds,
      columnSizing,
      rowHeight: preferences.rowHeight,
    } satisfies StoredEntityTablePreferences),
  );
}
