import { sql, type SQL } from 'drizzle-orm';
import { duckDbIdentifierName } from '../duckdb/sql.js';

export type TelemetrySqlDialectName = 'duckdb' | 'basin-sql';

export interface TelemetrySqlDialect {
  readonly name: TelemetrySqlDialectName;
  readonly supportsSyntheticSeriesTable: boolean;
  identifierName(name: string): string;
  percentileCont(expression: string, percentile: number): string;
  arrayContainsExpression(arrayExpression: string, valueExpression: string): string;
  arrayIsNotEmptyExpression(arrayExpression: string): string;
  arrayHasAnyExpression(arrayExpression: string, valuesExpression: string): string;
  arrayHasAllExpression(arrayExpression: string, valuesExpression: string): string;
  stringArrayExpression(values: readonly string[]): string;
  syntheticSeriesTableExpression(start: number, endExclusive: number, step: number): string;
  /** Extract nested JSON as unquoted text using literal object keys, not SQL/JSON paths. */
  jsonTextExpression(columnExpression: string, keys: readonly string[]): string;
}

export const duckDbTelemetrySqlDialect: TelemetrySqlDialect = {
  name: 'duckdb',
  supportsSyntheticSeriesTable: true,
  identifierName: duckDbIdentifierName,
  percentileCont: (expression, percentile) =>
    `quantile_cont(${expression}, ${percentileLiteral(percentile)})`,
  arrayContainsExpression: (arrayExpression, valueExpression) =>
    `list_contains(${arrayExpression}, ${valueExpression})`,
  arrayIsNotEmptyExpression: (arrayExpression) =>
    `coalesce(array_length(${arrayExpression}), 0) > 0`,
  arrayHasAnyExpression: (arrayExpression, valuesExpression) =>
    `list_has_any(${arrayExpression}, ${valuesExpression})`,
  arrayHasAllExpression: (arrayExpression, valuesExpression) =>
    `list_has_all(${arrayExpression}, ${valuesExpression})`,
  stringArrayExpression: (values) => `[${values.join(', ')}]`,
  syntheticSeriesTableExpression: (start, endExclusive, step) =>
    `range(CAST(${safeIntegerLiteral(start, 'series start')} AS BIGINT), CAST(${safeIntegerLiteral(
      endExclusive,
      'series end',
    )} AS BIGINT), CAST(${safeIntegerLiteral(step, 'series step')} AS BIGINT))`,
  jsonTextExpression: (columnExpression, keys) => {
    const path = `$${keys.map((key) => `.${JSON.stringify(key)}`).join('')}`;
    return `json_extract_string(${columnExpression}, ${sqlStringLiteral(path)})`;
  },
};

export const basinSqlTelemetrySqlDialect: TelemetrySqlDialect = {
  name: 'basin-sql',
  supportsSyntheticSeriesTable: false,
  identifierName: duckDbIdentifierName,
  percentileCont: (expression, percentile) =>
    `PERCENTILE_CONT(${percentileLiteral(percentile)}) WITHIN GROUP (ORDER BY ${expression})`,
  arrayContainsExpression: (arrayExpression, valueExpression) =>
    jsonStringArrayContainsExpression(arrayExpression, valueExpression),
  arrayIsNotEmptyExpression: (arrayExpression) => `contains(coalesce(${arrayExpression}, ''), '"')`,
  arrayHasAnyExpression: (arrayExpression, valuesExpression) =>
    `contains(coalesce(${arrayExpression}, ''), ${valuesExpression})`,
  arrayHasAllExpression: (arrayExpression, valuesExpression) =>
    `contains(coalesce(${arrayExpression}, ''), ${valuesExpression})`,
  stringArrayExpression: (values) => `make_array(${values.join(', ')})`,
  syntheticSeriesTableExpression: () => {
    throw new Error('Basin SQL does not support synthetic series table functions');
  },
  jsonTextExpression: (columnExpression, keys) =>
    `json_as_text(${columnExpression}, ${keys.map(sqlStringLiteral).join(', ')})`,
};

export function telemetryRegexMatches(
  dialect: TelemetrySqlDialect,
  expression: SQL,
  pattern: string,
): SQL {
  return dialect.name === 'basin-sql'
    ? sql`regexp_match(${expression}, ${pattern}) IS NOT NULL`
    : sql`regexp_matches(${expression}, ${pattern})`;
}

export function telemetryArrayContains(
  dialect: TelemetrySqlDialect,
  arrayExpression: SQL,
  valueExpression: SQL,
): SQL {
  if (dialect.name === 'basin-sql') {
    return sql`contains(coalesce(${arrayExpression}, ''), concat('"', ${valueExpression}, '"'))`;
  }
  return sql`list_contains(${arrayExpression}, ${valueExpression})`;
}

export function telemetryArrayHasAny(
  dialect: TelemetrySqlDialect,
  arrayExpression: SQL,
  values: readonly SQL[],
): SQL {
  if (dialect.name === 'basin-sql') {
    return sql.join(
      values.map((value) => telemetryArrayContains(dialect, arrayExpression, value)),
      sql` OR `,
    );
  }
  const valueArray = telemetryStringArraySql(dialect, values);
  return sql`list_has_any(${arrayExpression}, ${valueArray})`;
}

export function telemetryArrayHasAll(
  dialect: TelemetrySqlDialect,
  arrayExpression: SQL,
  values: readonly SQL[],
): SQL {
  if (dialect.name === 'basin-sql') {
    return sql.join(
      values.map((value) => telemetryArrayContains(dialect, arrayExpression, value)),
      sql` AND `,
    );
  }
  const valueArray = telemetryStringArraySql(dialect, values);
  return sql`list_has_all(${arrayExpression}, ${valueArray})`;
}

function telemetryStringArraySql(dialect: TelemetrySqlDialect, values: readonly SQL[]): SQL {
  const joined = sql.join([...values], sql`, `);
  return dialect.name === 'basin-sql' ? sql`make_array(${joined})` : sql`[${joined}]`;
}

function jsonStringArrayContainsExpression(
  arrayExpression: string,
  valueExpression: string,
): string {
  return `contains(coalesce(${arrayExpression}, ''), concat('"', ${valueExpression}, '"'))`;
}

function sqlStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function percentileLiteral(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Invalid percentile: ${value}`);
  }
  return value.toFixed(2);
}

function safeIntegerLiteral(value: number, label: string): string {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`SQL ${label} must be a safe integer`);
  }
  return String(value);
}
