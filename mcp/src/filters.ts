/**
 * Structured list filters for the Provon read API.
 *
 * The API accepts a JSON array of conditions combined with AND. The MCP surface
 * only exposes columns each entity can actually filter on, because the API
 * silently drops unknown columns and invalid operators; trusting an arbitrary
 * string would turn a filter into a no-op without telling the caller.
 */

export type FilterConditionType =
  | 'datetime'
  | 'string'
  | 'stringOptions'
  | 'arrayOptions'
  | 'number'
  | 'null';

export type FilterConditionOperator =
  | '='
  | '>'
  | '<'
  | '>='
  | '<='
  | 'contains'
  | 'does not contain'
  | 'starts with'
  | 'ends with'
  | 'any of'
  | 'none of'
  | 'all of'
  | 'is null'
  | 'is not null';

export type FilterConditionValue = string | number | readonly string[] | null;

export interface FilterCondition {
  type: FilterConditionType;
  column: string;
  operator: FilterConditionOperator;
  value: FilterConditionValue;
}

export const TRACE_FILTER_COLUMNS = {
  name: 'stringOptions',
  model: 'arrayOptions',
  provider: 'arrayOptions',
  agent: 'arrayOptions',
  workflow: 'arrayOptions',
  guardrail_rules: 'arrayOptions',
  userId: 'stringOptions',
  conversationId: 'stringOptions',
  environment: 'arrayOptions',
  type: 'arrayOptions',
  input_preview: 'string',
  output_preview: 'string',
  duration_ms: 'number',
  total_cost_usd: 'number',
  total_tokens: 'number',
  input_tokens: 'number',
  output_tokens: 'number',
  span_count: 'number',
  error_span_count: 'number',
  started_at: 'datetime',
} as const;

export const CONVERSATION_FILTER_COLUMNS = {
  conversationId: 'stringOptions',
  model: 'arrayOptions',
  userId: 'arrayOptions',
  duration_ms: 'number',
  total_cost_usd: 'number',
  total_tokens: 'number',
  input_tokens: 'number',
  output_tokens: 'number',
  trace_count: 'number',
  span_count: 'number',
  error_span_count: 'number',
  started_at: 'datetime',
} as const;

type ColumnTypes = Readonly<Record<string, FilterConditionType>>;

const OPERATORS: Record<FilterConditionType, readonly FilterConditionOperator[]> = {
  datetime: ['>', '<', '>=', '<='],
  string: ['=', 'contains', 'does not contain', 'starts with', 'ends with'],
  stringOptions: ['any of', 'none of'],
  arrayOptions: ['any of', 'none of', 'all of'],
  number: ['=', '>', '<', '>=', '<='],
  null: ['is null', 'is not null'],
};

export function traceFilterColumnsDescription(): string {
  return Object.keys(TRACE_FILTER_COLUMNS).join(', ');
}

export function conversationFilterColumnsDescription(): string {
  return Object.keys(CONVERSATION_FILTER_COLUMNS).join(', ');
}

export interface ParsedFilters {
  conditions: FilterCondition[];
}

/** Parse and validate wire-shaped filter conditions for one entity. */
export function parseFilterConditions(
  value: unknown,
  columns: ColumnTypes,
): ParsedFilters | string {
  if (value === undefined || value === null) return { conditions: [] };
  if (!Array.isArray(value)) return 'filters must be an array of conditions.';
  if (value.length > 20) return 'filters supports at most 20 conditions.';

  const conditions: FilterCondition[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return `filters[${index}] must be an object.`;
    }
    const record = raw as Record<string, unknown>;
    const type = record['type'];
    const column = record['column'];
    const operator = record['operator'];
    if (typeof type !== 'string' || !Object.hasOwn(OPERATORS, type)) {
      return `filters[${index}].type must be one of: ${Object.keys(OPERATORS).join(', ')}.`;
    }
    if (typeof column !== 'string' || !column.trim()) {
      return `filters[${index}].column must be a non-empty string.`;
    }
    const expectedType = Object.hasOwn(columns, column) ? columns[column] : undefined;
    if (!expectedType) {
      return (
        `Unsupported filter column "${column}". Supported columns: ` +
        `${Object.keys(columns).join(', ')}.`
      );
    }
    if (type !== 'null' && type !== expectedType) {
      return `filters[${index}].type must be "${expectedType}" for column "${column}".`;
    }
    if (typeof operator !== 'string' || !isOperator(operator, type as FilterConditionType)) {
      return `filters[${index}].operator is not valid for type "${type}".`;
    }
    const parsedValue = parseValue(record['value'], type as FilterConditionType);
    if (parsedValue === undefined) {
      return `filters[${index}].value does not match type "${type}".`;
    }
    conditions.push({
      type: type as FilterConditionType,
      column: column.trim(),
      operator: operator as FilterConditionOperator,
      value: parsedValue,
    });
  }
  return { conditions };
}

function isOperator(value: string, type: FilterConditionType): value is FilterConditionOperator {
  return (OPERATORS[type] as readonly string[]).includes(value);
}

function parseValue(value: unknown, type: FilterConditionType): FilterConditionValue | undefined {
  switch (type) {
    case 'datetime':
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'string':
      return typeof value === 'string' ? value : undefined;
    case 'stringOptions':
    case 'arrayOptions': {
      if (!Array.isArray(value) || value.length === 0) return undefined;
      const values = value.filter(
        (entry): entry is string => typeof entry === 'string' && entry.length > 0,
      );
      if (values.length !== value.length) return undefined;
      return [...new Set(values)];
    }
    case 'null':
      return value === null ? null : undefined;
  }
}
