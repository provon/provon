/**
 * List-filter contract (browser-safe, platform-agnostic).
 *
 * Single source of truth for the operator model consumed by every list view
 * that renders the common entity table (traces, conversations, users, findings).
 *
 * Design:
 * - `filterOperators[type]` declares which operators each column type allows.
 * - `singleFilter` is the zod discriminated union over `type` — one schema per
 *   filter type. A `FilterState` is a list of conditions combined with AND.
 * - `FilterColumnDef` maps a UI column id to a column `type` plus the backend
 *   `param` it translates to, so the UI, URL, and backend request never drift.
 *
 * This module never builds SQL. Backend packages translate `FilterState` into
 * their own dialect (DuckDB / SQLite) using their own safe builders.
 */
import * as z from 'zod/mini';
import './zod-mini-locale.js';

/**
 * Operators available per column type.
 *
 * - `datetime`: epoch-ms comparisons.
 * - `string`: single-value text predicates.
 * - `stringOptions`: multi-select over a scalar column (membership).
 * - `arrayOptions`: multi-select over a rollup array column.
 * - `number`: numeric comparisons.
 * - `null`: presence checks (no value).
 */
export const filterOperators = {
  datetime: ['>', '<', '>=', '<='],
  string: ['=', 'contains', 'does not contain', 'starts with', 'ends with'],
  stringOptions: ['any of', 'none of'],
  arrayOptions: ['any of', 'none of', 'all of'],
  number: ['=', '>', '<', '>=', '<='],
  null: ['is null', 'is not null'],
} as const;

export type FilterColumnType = keyof typeof filterOperators;

export type FilterOperator = (typeof filterOperators)[FilterColumnType][number];

export const datetimeFilter = z.object({
  type: z.literal('datetime'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.datetime),
  /** Epoch milliseconds; `null` while the condition is still unfilled. */
  value: z.nullable(z.number()),
});

export const stringFilter = z.object({
  type: z.literal('string'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.string),
  value: z.string(),
});

export const stringOptionsFilter = z.object({
  type: z.literal('stringOptions'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.stringOptions),
  value: z.array(z.string()).check(
    z.refine((values) => values.length > 0, {
      message: 'value must contain at least one option',
    }),
  ),
});

export const arrayOptionsFilter = z.object({
  type: z.literal('arrayOptions'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.arrayOptions),
  value: z.array(z.string()).check(
    z.refine((values) => values.length > 0, {
      message: 'value must contain at least one option',
    }),
  ),
});

export const numberFilter = z.object({
  type: z.literal('number'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.number),
  /** `null` while the condition is still unfilled. */
  value: z.nullable(z.number()),
});

export const nullFilter = z.object({
  type: z.literal('null'),
  column: z.string().check(z.minLength(1)),
  operator: z.enum(filterOperators.null),
  value: z.null(),
});

/** A single, fully-specified filter condition. */
export const singleFilter = z.discriminatedUnion('type', [
  datetimeFilter,
  stringFilter,
  stringOptionsFilter,
  arrayOptionsFilter,
  numberFilter,
  nullFilter,
]);

export type FilterCondition = z.infer<typeof singleFilter>;

/** A list of conditions combined with AND. */
export const filterState = z.array(singleFilter);

export type FilterState = z.infer<typeof filterState>;

/**
 * Declarative description of a filterable column.
 *
 * `id` is the UI/URL identifier (matches the column id rendered in the table).
 * `type` decides which operators are offered. `param` is the backend request
 * key the column translates to. `optionsKey` names the rollup field the UI uses
 * to source candidate option values for `stringOptions` / `arrayOptions`.
 */
export interface FilterColumnDef {
  id: string;
  label: string;
  type: FilterColumnType;
  param: string;
  optionsKey?: string;
}

/** Operators allowed for a column type, in display order. */
export function operatorsForType(type: FilterColumnType): readonly FilterOperator[] {
  return filterOperators[type];
}

/**
 * Condition a freshly added filter row starts with: the column's default
 * operator and an unfilled value, so the row exists in the editor without
 * narrowing results until the user supplies a value.
 */
export function defaultFilterCondition(
  column: Pick<FilterColumnDef, 'id' | 'type'>,
): FilterCondition {
  switch (column.type) {
    case 'datetime':
      return { type: 'datetime', column: column.id, operator: '>', value: null };
    case 'number':
      return { type: 'number', column: column.id, operator: '=', value: null };
    case 'string':
      return { type: 'string', column: column.id, operator: 'contains', value: '' };
    case 'stringOptions':
      return { type: 'stringOptions', column: column.id, operator: 'any of', value: [] };
    case 'arrayOptions':
      return { type: 'arrayOptions', column: column.id, operator: 'any of', value: [] };
    case 'null':
      return { type: 'null', column: column.id, operator: 'is null', value: null };
  }
}

/**
 * Parse an unknown value (e.g. decoded from a URL) into a valid `FilterState`,
 * dropping any condition that fails validation. Never throws.
 */
export function parseFilterState(value: unknown): FilterState {
  if (!Array.isArray(value)) return [];
  const conditions: FilterState = [];
  for (const candidate of value) {
    const parsed = singleFilter.safeParse(candidate);
    if (parsed.success) conditions.push(parsed.data);
  }
  return conditions;
}

/**
 * Whether a condition carries enough input to narrow a result set.
 *
 * Conditions are edited in place in the filter sidebar, so a freshly added
 * condition starts incomplete. Incomplete conditions must not filter rows, be
 * counted as active, be sent to the backend, or be encoded into URLs.
 */
export function isFilterConditionComplete(condition: FilterCondition): boolean {
  switch (condition.type) {
    case 'null':
      return true;
    case 'string':
      return condition.value.trim().length > 0;
    case 'stringOptions':
    case 'arrayOptions':
      return condition.value.length > 0;
    case 'datetime':
    case 'number':
      return condition.value !== null && Number.isFinite(condition.value);
  }
}

/** Complete conditions only; preserves order and drops in-progress edits. */
export function completeFilterState(state: FilterState | undefined): FilterState {
  return (state ?? []).filter(isFilterConditionComplete);
}

/** Encode a `FilterState` for URL storage. Empty state encodes to ''. */
export function encodeFilterState(state: FilterState): string {
  const complete = completeFilterState(state);
  return complete.length === 0 ? '' : JSON.stringify(complete);
}

/** Decode a URL value into a validated `FilterState`. Never throws. */
export function decodeFilterState(value: string | null | undefined): FilterState {
  if (!value) return [];
  try {
    return parseFilterState(JSON.parse(value));
  } catch {
    return [];
  }
}

/**
 * Value a row exposes for a filter column: a scalar (string / number / null)
 * or a list (for `arrayOptions` rollup columns). Returned by the accessor that
 * callers pass to {@link evaluateFilterCondition} / {@link evaluateFilterState}.
 */
export type FilterFieldValue = string | number | null | readonly string[];

/** Evaluate a single condition against a row's value for that column. */
export function evaluateFilterCondition(
  condition: FilterCondition,
  value: FilterFieldValue,
): boolean {
  switch (condition.type) {
    case 'datetime':
    case 'number': {
      if (condition.value === null) return true;
      const numeric = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(numeric)) return false;
      return compareNumber(numeric, condition.operator, condition.value);
    }
    case 'string': {
      const text = typeof value === 'string' ? value : '';
      return compareString(text, condition.operator, condition.value);
    }
    case 'stringOptions': {
      const scalar = scalarString(value);
      const selected = new Set(condition.value);
      const matched = scalar !== null && selected.has(scalar);
      return condition.operator === 'any of' ? matched : !matched;
    }
    case 'arrayOptions': {
      const values = arrayStrings(value);
      const present = new Set(values);
      switch (condition.operator) {
        case 'any of':
          return condition.value.some((option) => present.has(option));
        case 'none of':
          return !condition.value.some((option) => present.has(option));
        case 'all of':
          return condition.value.every((option) => present.has(option));
      }
      return false;
    }
    case 'null': {
      const isNull = value === null || value === undefined || value === '';
      return condition.operator === 'is null' ? isNull : !isNull;
    }
  }
}

/**
 * Evaluate a whole `FilterState` (AND-combined) against a row. `getValue`
 * resolves a column id to the row's value for that column.
 */
export function evaluateFilterState(
  state: FilterState | undefined,
  getValue: (column: string) => FilterFieldValue,
): boolean {
  if (!state || state.length === 0) return true;
  return state.every((condition) =>
    isFilterConditionComplete(condition)
      ? evaluateFilterCondition(condition, getValue(condition.column))
      : true,
  );
}

function scalarString(value: FilterFieldValue): string | null {
  if (typeof value === 'string') return value.length > 0 ? value : null;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.length > 0 ? value[0]! : null;
  return null;
}

function arrayStrings(value: FilterFieldValue): readonly string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.length > 0 ? [value] : [];
  if (typeof value === 'number') return [String(value)];
  return [];
}

function compareNumber(actual: number, operator: FilterOperator, expected: number): boolean {
  switch (operator) {
    case '=':
      return actual === expected;
    case '>':
      return actual > expected;
    case '<':
      return actual < expected;
    case '>=':
      return actual >= expected;
    case '<=':
      return actual <= expected;
    default:
      return false;
  }
}

function compareString(actual: string, operator: FilterOperator, expected: string): boolean {
  const a = actual.toLowerCase();
  const b = expected.toLowerCase();
  switch (operator) {
    case '=':
      return a === b;
    case 'contains':
      return a.includes(b);
    case 'does not contain':
      return !a.includes(b);
    case 'starts with':
      return a.startsWith(b);
    case 'ends with':
      return a.endsWith(b);
    default:
      return false;
  }
}
