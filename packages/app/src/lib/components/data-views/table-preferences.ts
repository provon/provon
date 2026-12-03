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

function sanitizeColumnOrderIds(value: unknown, columns: { id: string }[]): string[] | null {
  if (!Array.isArray(value)) return null;

  const allowedColumnIds = new Set(columns.map((column) => column.id));
  const seen = new Set<string>();
  const orderedColumnIds = value.filter((columnId): columnId is string => {
    if (typeof columnId !== 'string') return false;
    if (!allowedColumnIds.has(columnId) || seen.has(columnId)) return false;
    seen.add(columnId);
    return true;
  });

  for (const column of columns) {
    if (!seen.has(column.id)) orderedColumnIds.push(column.id);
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
    columnOrderIds: sanitizeColumnOrderIds(stored.columnOrderIds, columns) ?? undefined,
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
    sanitizeColumnOrderIds(preferences.columnOrderIds, columns) ??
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
