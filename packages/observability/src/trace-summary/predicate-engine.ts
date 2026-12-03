import * as z from 'zod/mini';
import '../zod-mini-locale.js';

export const PREDICATE_RULE_VERSION = 1 as const;

export type PredicateFieldType = 'string' | 'number' | 'boolean' | 'string_array' | 'timestamp';

export type PredicateOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is_null'
  | 'is_not_null'
  | 'any_of'
  | 'none_of'
  | 'all_of';

export type PredicateValue = string | number | boolean | readonly string[];

export interface PredicateFieldDefinition {
  id: string;
  label: string;
  type: PredicateFieldType;
  nullable?: boolean;
  operators: readonly PredicateOperator[];
  helper?: string;
}

export type PredicateFieldRegistry = Record<string, PredicateFieldDefinition>;

export interface Predicate {
  field: string;
  op: PredicateOperator;
  value?: PredicateValue;
}

export type PredicateExpr =
  | { all: PredicateExpr[] }
  | { any: PredicateExpr[] }
  | { not: PredicateExpr }
  | Predicate;

export interface PredicateRule {
  version: typeof PREDICATE_RULE_VERSION;
  source: string;
  where: PredicateExpr;
}

export interface PredicateRuleParseResult {
  rule: PredicateRule;
  configured: boolean;
  issues: string[];
}

export interface PredicateRuleParseOptions {
  source: string;
}

export interface PredicateRuleSemanticOptions extends PredicateRuleParseOptions {
  registry: PredicateFieldRegistry;
}

export interface PredicateRuleEvaluationOptions<T> extends PredicateRuleSemanticOptions {
  getValue: (target: T, field: string) => PredicateValue | null | undefined;
}

export const PREDICATE_STRING_OPERATORS = [
  'eq',
  'neq',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'any_of',
  'none_of',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_NULLABLE_STRING_OPERATORS = [
  ...PREDICATE_STRING_OPERATORS,
  'is_null',
  'is_not_null',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_NUMBER_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_NULLABLE_NUMBER_OPERATORS = [
  ...PREDICATE_NUMBER_OPERATORS,
  'is_null',
  'is_not_null',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_BOOLEAN_OPERATORS = [
  'eq',
  'neq',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_ARRAY_OPERATORS = [
  'any_of',
  'none_of',
  'all_of',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_TIMESTAMP_OPERATORS = [
  'gt',
  'gte',
  'lt',
  'lte',
] as const satisfies readonly PredicateOperator[];

export const PREDICATE_NULLABLE_TIMESTAMP_OPERATORS = [
  ...PREDICATE_TIMESTAMP_OPERATORS,
  'is_null',
  'is_not_null',
] as const satisfies readonly PredicateOperator[];

export function defaultPredicateRule(source: string): PredicateRule {
  return { version: PREDICATE_RULE_VERSION, source, where: { all: [] } };
}

export function defaultPredicateRuleJson(source: string): string {
  return JSON.stringify(defaultPredicateRule(source), null, 2);
}

const predicateOperatorSchema = z.enum([
  'eq',
  'neq',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_null',
  'is_not_null',
  'any_of',
  'none_of',
  'all_of',
]);

const predicateExprSchema: z.ZodMiniType<PredicateExpr> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(predicateExprSchema).check(z.maxLength(50)) }),
    z.strictObject({ any: z.array(predicateExprSchema).check(z.minLength(1), z.maxLength(50)) }),
    z.strictObject({ not: predicateExprSchema }),
    z.strictObject({
      field: z.string().check(z.minLength(1)),
      op: predicateOperatorSchema,
      value: z.optional(z.unknown()),
    }) as z.ZodMiniType<Predicate>,
  ]),
);

const predicateRuleSchema: z.ZodMiniType<PredicateRule> = z.strictObject({
  version: z.literal(PREDICATE_RULE_VERSION),
  source: z.string().check(z.minLength(1)),
  where: predicateExprSchema,
});

export function predicateFields(registry: PredicateFieldRegistry): PredicateFieldDefinition[] {
  return Object.values(registry);
}

export function predicateFieldDefinition(
  registry: PredicateFieldRegistry,
  field: string,
): PredicateFieldDefinition | undefined {
  return registry[field];
}

export function predicateOperatorsForField(
  registry: PredicateFieldRegistry,
  field: string,
): readonly PredicateOperator[] {
  return predicateFieldDefinition(registry, field)?.operators ?? [];
}

export function parsePredicateRule(
  raw: unknown,
  options: PredicateRuleParseOptions,
): PredicateRuleParseResult {
  const fallback = defaultPredicateRule(options.source);
  if (isBlank(raw)) return { rule: fallback, configured: false, issues: [] };

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { rule: fallback, configured: false, issues: [] };
    try {
      return parseStructuredPredicateRule(JSON.parse(trimmed), options.source);
    } catch (err) {
      return {
        rule: fallback,
        configured: true,
        issues: [`Rule must be valid JSON: ${errorMessage(err)}`],
      };
    }
  }

  return parseStructuredPredicateRule(raw, options.source);
}

export function validatePredicateRule(
  raw: unknown,
  options: PredicateRuleSemanticOptions,
): string[] {
  const parsed = parsePredicateRule(raw, options);
  return parsed.issues.length > 0
    ? parsed.issues
    : semanticPredicateRuleIssues(parsed.rule, options.registry);
}

export function evaluatePredicateRule<T>(
  target: T,
  raw: unknown,
  options: PredicateRuleEvaluationOptions<T>,
): boolean {
  const parsed = parsePredicateRule(raw, options);
  if (parsed.issues.length > 0) return false;
  const semanticIssues = semanticPredicateRuleIssues(parsed.rule, options.registry);
  if (semanticIssues.length > 0) return false;
  return evaluatePredicateExpr(target, parsed.rule.where, options);
}

function parseStructuredPredicateRule(value: unknown, source: string): PredicateRuleParseResult {
  const fallback = defaultPredicateRule(source);
  const parsed = predicateRuleSchema.safeParse(value);
  if (!parsed.success) {
    return {
      rule: fallback,
      configured: true,
      issues: parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }
  if (parsed.data.source !== source) {
    return {
      rule: parsed.data,
      configured: true,
      issues: [`source must be "${source}".`],
    };
  }
  return { rule: parsed.data, configured: true, issues: [] };
}

function semanticPredicateRuleIssues(
  rule: PredicateRule,
  registry: PredicateFieldRegistry,
): string[] {
  const issues: string[] = [];
  validatePredicateExpr(rule.where, 'where', registry, issues, 0);
  return issues;
}

function validatePredicateExpr(
  expr: PredicateExpr,
  path: string,
  registry: PredicateFieldRegistry,
  issues: string[],
  depth: number,
): void {
  if (depth > 8) {
    issues.push(`${path}: nested rule depth must not exceed 8.`);
    return;
  }
  if ('all' in expr) {
    expr.all.forEach((child, index) =>
      validatePredicateExpr(child, `${path}.all[${index}]`, registry, issues, depth + 1),
    );
    return;
  }
  if ('any' in expr) {
    expr.any.forEach((child, index) =>
      validatePredicateExpr(child, `${path}.any[${index}]`, registry, issues, depth + 1),
    );
    return;
  }
  if ('not' in expr) {
    validatePredicateExpr(expr.not, `${path}.not`, registry, issues, depth + 1);
    return;
  }
  validatePredicate(expr, path, registry, issues);
}

function validatePredicate(
  predicate: Predicate,
  path: string,
  registry: PredicateFieldRegistry,
  issues: string[],
): void {
  const field = predicateFieldDefinition(registry, predicate.field);
  if (!field) {
    issues.push(`${path}.field: unsupported field "${predicate.field}".`);
    return;
  }
  if (!field.operators.includes(predicate.op)) {
    issues.push(
      `${path}.op: operator "${predicate.op}" is not supported for ${field.label}. Allowed operators: ${field.operators.join(', ')}.`,
    );
    return;
  }

  if (predicate.op === 'is_null' || predicate.op === 'is_not_null') {
    if (!field.nullable) issues.push(`${path}.op: ${field.label} is not nullable.`);
    if ('value' in predicate)
      issues.push(`${path}.value: ${predicate.op} must not include a value.`);
    return;
  }

  if (!('value' in predicate) || predicate.value === undefined || predicate.value === null) {
    issues.push(`${path}.value: value is required for ${predicate.op}.`);
    return;
  }

  if (predicate.op === 'any_of' || predicate.op === 'none_of' || predicate.op === 'all_of') {
    if (!isNonEmptyStringArray(predicate.value)) {
      issues.push(`${path}.value: ${predicate.op} requires a non-empty string array.`);
    }
    return;
  }

  switch (field.type) {
    case 'string':
      if (typeof predicate.value !== 'string') {
        issues.push(`${path}.value: ${field.label} requires a string value.`);
      }
      return;
    case 'number':
    case 'timestamp':
      if (typeof predicate.value !== 'number' || !Number.isFinite(predicate.value)) {
        issues.push(`${path}.value: ${field.label} requires a finite number.`);
      }
      return;
    case 'boolean':
      if (typeof predicate.value !== 'boolean') {
        issues.push(`${path}.value: ${field.label} requires a boolean value.`);
      }
      return;
    case 'string_array':
      issues.push(`${path}.op: ${predicate.op} is not supported for ${field.label}.`);
      return;
  }
}

function evaluatePredicateExpr<T>(
  target: T,
  expr: PredicateExpr,
  options: PredicateRuleEvaluationOptions<T>,
): boolean {
  if ('all' in expr)
    return expr.all.every((child) => evaluatePredicateExpr(target, child, options));
  if ('any' in expr) return expr.any.some((child) => evaluatePredicateExpr(target, child, options));
  if ('not' in expr) return !evaluatePredicateExpr(target, expr.not, options);
  return evaluatePredicate(target, expr, options);
}

function evaluatePredicate<T>(
  target: T,
  predicate: Predicate,
  options: PredicateRuleEvaluationOptions<T>,
): boolean {
  const actual = options.getValue(target, predicate.field);
  if (predicate.op === 'is_null') return isNullishPredicateValue(actual);
  if (predicate.op === 'is_not_null') return !isNullishPredicateValue(actual);
  if (actual === null || actual === undefined) return false;

  switch (predicate.op) {
    case 'eq':
      return compareEquality(actual, predicate.value, false);
    case 'neq':
      return compareEquality(actual, predicate.value, true);
    case 'contains':
      return compareText(actual, predicate.value, (actualText, expectedText) =>
        actualText.includes(expectedText),
      );
    case 'not_contains':
      return compareText(
        actual,
        predicate.value,
        (actualText, expectedText) => !actualText.includes(expectedText),
      );
    case 'starts_with':
      return compareText(actual, predicate.value, (actualText, expectedText) =>
        actualText.startsWith(expectedText),
      );
    case 'ends_with':
      return compareText(actual, predicate.value, (actualText, expectedText) =>
        actualText.endsWith(expectedText),
      );
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return compareNumeric(actual, predicate.op, predicate.value);
    case 'any_of':
    case 'none_of':
    case 'all_of':
      return compareMembership(actual, predicate.op, predicate.value);
  }
}

function compareEquality(
  actual: PredicateValue,
  expected: Predicate['value'],
  negate: boolean,
): boolean {
  if (Array.isArray(actual)) {
    const matched = typeof expected === 'string' && actual.includes(expected);
    return negate ? !matched : matched;
  }
  const matched = actual === expected;
  return negate ? !matched : matched;
}

function compareText(
  actual: PredicateValue,
  expected: Predicate['value'],
  compare: (actualText: string, expectedText: string) => boolean,
): boolean {
  if (typeof expected !== 'string') return false;
  const actualText = Array.isArray(actual) ? actual.join('\n') : String(actual);
  return compare(actualText.toLowerCase(), expected.toLowerCase());
}

function compareNumeric(
  actual: PredicateValue,
  op: 'gt' | 'gte' | 'lt' | 'lte',
  expected: Predicate['value'],
): boolean {
  const actualNumber = typeof actual === 'number' ? actual : Number(actual);
  const expectedNumber = typeof expected === 'number' ? expected : Number(expected);
  if (!Number.isFinite(actualNumber) || !Number.isFinite(expectedNumber)) return false;
  if (op === 'gt') return actualNumber > expectedNumber;
  if (op === 'gte') return actualNumber >= expectedNumber;
  if (op === 'lt') return actualNumber < expectedNumber;
  return actualNumber <= expectedNumber;
}

function compareMembership(
  actual: PredicateValue,
  op: 'any_of' | 'none_of' | 'all_of',
  expected: Predicate['value'],
): boolean {
  if (!isNonEmptyStringArray(expected)) return false;
  const actualValues = Array.isArray(actual) ? actual : [String(actual)];
  const present = new Set(actualValues);
  if (op === 'any_of') return expected.some((value) => present.has(value));
  if (op === 'none_of') return !expected.some((value) => present.has(value));
  return expected.every((value) => present.has(value));
}

function isNullishPredicateValue(value: PredicateValue | null | undefined): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string')
  );
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
