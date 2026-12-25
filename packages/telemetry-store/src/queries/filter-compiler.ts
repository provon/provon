import { sql, type SQL } from 'drizzle-orm';
import {
  isFilterConditionComplete,
  type FilterCondition,
  type FilterState,
} from '@provon/observability/list-filter';
import { duckDbIdentifier } from '../duckdb/sql.js';
import {
  duckDbTelemetrySqlDialect,
  telemetryArrayHasAll,
  telemetryArrayHasAny,
  type TelemetrySqlDialect,
} from '../sql/dialect.js';

/**
 * Maps a filter column id (UI/URL identifier from a `FilterColumnDef`) to the
 * physical column or derived collection membership. Each entity supplies its
 * own bindings so the compiler stays independent of entity and storage layout.
 */
export type FilterColumnSqlMap = Record<
  string,
  | string
  | {
      /** Membership in a derived collection without materializing another column. */
      contains: (value: string, dialect: TelemetrySqlDialect) => SQL;
    }
>;

/**
 * Compile a `FilterState` (AND-combined column conditions) into a single SQL
 * predicate for a DuckDB summary table. Conditions whose column is absent from
 * `columnMap` or that are still unfilled are ignored, so callers expose exactly
 * the columns they support. Returns `null` when there is nothing to filter.
 */
export function compileFilterStateToDuckDb(
  state: FilterState | undefined,
  columnMap: FilterColumnSqlMap,
  dialect: TelemetrySqlDialect = duckDbTelemetrySqlDialect,
): SQL | null {
  if (!state || state.length === 0) return null;
  const predicates: SQL[] = [];
  for (const condition of state) {
    const columnName = columnMap[condition.column];
    if (!columnName || !isFilterConditionComplete(condition)) continue;
    const predicate =
      typeof columnName === 'string'
        ? compileCondition(condition, duckDbIdentifier(columnName), dialect)
        : collectionPredicate(condition, columnName.contains, dialect);
    if (predicate) predicates.push(predicate);
  }
  if (predicates.length === 0) return null;
  return sql`(${sql.join(predicates, sql` AND `)})`;
}

function collectionPredicate(
  condition: FilterCondition,
  contains: (value: string, dialect: TelemetrySqlDialect) => SQL,
  dialect: TelemetrySqlDialect,
): SQL {
  if (condition.type !== 'arrayOptions' || condition.value.length === 0) return sql`FALSE`;
  const predicates = condition.value.map((value) => contains(value, dialect));
  const combined = sql`(${sql.join(predicates, condition.operator === 'all of' ? sql` AND ` : sql` OR `)})`;
  return condition.operator === 'none of' ? sql`NOT ${combined}` : combined;
}

function compileCondition(
  condition: FilterCondition,
  column: SQL,
  dialect: TelemetrySqlDialect,
): SQL | null {
  switch (condition.type) {
    case 'datetime':
    case 'number':
      return condition.value === null
        ? null
        : numberPredicate(column, condition.operator, condition.value);
    case 'string':
      return stringPredicate(column, condition.operator, condition.value);
    case 'stringOptions':
      return scalarMembershipPredicate(column, condition.operator, condition.value);
    case 'arrayOptions':
      return arrayMembershipPredicate(column, condition.operator, condition.value, dialect);
    case 'null':
      return condition.operator === 'is null' ? sql`${column} IS NULL` : sql`${column} IS NOT NULL`;
  }
}

function numberPredicate(column: SQL, operator: string, value: number): SQL | null {
  switch (operator) {
    case '=':
      return sql`${column} = ${value}`;
    case '>':
      return sql`${column} > ${value}`;
    case '<':
      return sql`${column} < ${value}`;
    case '>=':
      return sql`${column} >= ${value}`;
    case '<=':
      return sql`${column} <= ${value}`;
    default:
      return null;
  }
}

function stringPredicate(column: SQL, operator: string, value: string): SQL | null {
  const haystack = sql`lower(coalesce(${column}, ''))`;
  const needle = sql`lower(${value})`;
  switch (operator) {
    case '=':
      return sql`${column} = ${value}`;
    case 'contains':
      return sql`contains(${haystack}, ${needle})`;
    case 'does not contain':
      return sql`NOT contains(${haystack}, ${needle})`;
    case 'starts with':
      return sql`starts_with(${haystack}, ${needle})`;
    case 'ends with':
      return sql`ends_with(${haystack}, ${needle})`;
    default:
      return null;
  }
}

function scalarMembershipPredicate(column: SQL, operator: string, values: string[]): SQL | null {
  if (values.length === 0) return null;
  const list = sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
  switch (operator) {
    case 'any of':
      return sql`${column} IN (${list})`;
    case 'none of':
      return sql`(${column} IS NULL OR ${column} NOT IN (${list}))`;
    default:
      return null;
  }
}

function arrayMembershipPredicate(
  column: SQL,
  operator: string,
  values: string[],
  dialect: TelemetrySqlDialect,
): SQL | null {
  if (values.length === 0) return null;
  const list = values.map((value) => sql`${value}`);
  switch (operator) {
    case 'any of':
      return telemetryArrayHasAny(dialect, column, list);
    case 'none of':
      return sql`NOT ${telemetryArrayHasAny(dialect, column, list)}`;
    case 'all of':
      return telemetryArrayHasAll(dialect, column, list);
    default:
      return null;
  }
}
