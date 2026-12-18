import { isRecord } from '../../json.js';
export type ToolCallDenylistOperator =
  | 'exists'
  | 'not_exists'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'any_of'
  | 'none_of'
  | 'shell_dangerous';

export interface ToolCallDenylistRule {
  id: string;
  toolPattern: string;
  argumentPath: string | null;
  operator: ToolCallDenylistOperator;
  expectedValue: unknown;
  reason: string | null;
  category: string;
}
const OPERATORS: readonly string[] = [
  'exists',
  'not_exists',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'any_of',
  'none_of',
  'shell_dangerous',
];

/** Explicit deny conditions only: no rules means no additional restriction. */
export function parseToolCallDenylistRules(
  params: Record<string, unknown> | undefined,
): ToolCallDenylistRule[] {
  if (params?.rules !== undefined && !Array.isArray(params.rules))
    throw new Error('tool-call denylist rules must be an array');
  if (params?.rulesJson !== undefined && typeof params.rulesJson !== 'string')
    throw new Error('tool-call denylist rulesJson must be a string');
  const raw =
    params?.rules ??
    (typeof params?.rulesJson === 'string' && params.rulesJson.trim()
      ? JSON.parse(params.rulesJson)
      : []);
  if (!Array.isArray(raw) || raw.length > 256)
    throw new Error('tool-call denylist rules must be an array of at most 256 entries');
  const ids = new Set<string>();
  return raw.map((value, index) => {
    if (!isRecord(value)) throw new Error(`tool-call denylist rule ${index + 1} must be an object`);
    const toolPattern = stringValue(value.toolPattern) ?? stringValue(value.tool);
    if (!toolPattern?.trim() || toolPattern.length > 256)
      throw new Error(`tool-call denylist rule ${index + 1} requires a bounded tool pattern`);
    if (value.field !== undefined && typeof value.field !== 'string')
      throw new Error('tool-call denylist field must be a string');
    const field = stringValue(value.field)?.trim();
    if (field === 'arguments.') throw new Error('invalid tool-call denylist argument path');
    const argumentPath = field ? (field.startsWith('arguments.') ? field.slice(10) : field) : null;
    if (
      argumentPath &&
      (argumentPath.length > 256 ||
        argumentPath
          .split('.')
          .some(
            (part) =>
              !part.trim() || ['__proto__', 'prototype', 'constructor'].includes(part.trim()),
          ))
    )
      throw new Error('invalid tool-call denylist argument path');
    const operator = value.op ?? (argumentPath ? 'eq' : 'exists');
    if (typeof operator !== 'string' || !OPERATORS.includes(operator))
      throw new Error('unknown tool-call denylist operator');
    if (
      !['exists', 'not_exists', 'shell_dangerous'].includes(operator) &&
      value.value === undefined
    )
      throw new Error('tool-call denylist comparison requires a value');
    if (
      ['any_of', 'none_of'].includes(operator) &&
      (!Array.isArray(value.value) || value.value.length === 0 || value.value.length > 256)
    )
      throw new Error('tool-call denylist set comparison requires a non-empty bounded array');
    const id = stringValue(value.id)?.trim() || `${toolPattern}:${argumentPath ?? 'tool'}:${index}`;
    if (ids.has(id)) throw new Error('duplicate tool-call denylist rule id');
    ids.add(id);
    return {
      id,
      toolPattern: toolPattern.trim(),
      argumentPath,
      operator: operator as ToolCallDenylistOperator,
      expectedValue: value.value,
      reason: stringValue(value.reason)?.trim() || null,
      category: stringValue(value.category)?.trim() || 'tool_call_denylist',
    };
  });
}
function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
