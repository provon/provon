import { isRecord } from '../../json.js';
import { hasCatastrophicShellCommand } from './shell-command.js';
import type { ToolCallDenylistRule } from './config.js';
export function toolCallDenylistRuleMatches(rule: ToolCallDenylistRule, actual: unknown): boolean {
  if (rule.operator === 'shell_dangerous') return hasCatastrophicShellCommand(actual);
  if (rule.operator === 'exists') return actual !== undefined && actual !== null;
  if (rule.operator === 'not_exists') return actual === undefined || actual === null;
  if (rule.operator === 'eq') return primitiveEquals(actual, rule.expectedValue);
  if (rule.operator === 'neq') return !primitiveEquals(actual, rule.expectedValue);
  if (rule.operator === 'any_of') {
    return arrayValue(rule.expectedValue).some((value) => primitiveEquals(actual, value));
  }
  if (rule.operator === 'none_of') {
    return arrayValue(rule.expectedValue).every((value) => !primitiveEquals(actual, value));
  }
  if (
    rule.operator === 'gt' ||
    rule.operator === 'gte' ||
    rule.operator === 'lt' ||
    rule.operator === 'lte'
  ) {
    const actualNumber = numberValue(actual);
    const expectedNumber = numberValue(rule.expectedValue);
    if (actualNumber === null || expectedNumber === null) return false;
    if (rule.operator === 'gt') return actualNumber > expectedNumber;
    if (rule.operator === 'gte') return actualNumber >= expectedNumber;
    if (rule.operator === 'lt') return actualNumber < expectedNumber;
    return actualNumber <= expectedNumber;
  }
  const actualText = textValue(actual);
  const expectedText = textValue(rule.expectedValue);
  if (actualText === null || expectedText === null) return false;
  if (rule.operator === 'contains') return actualText.includes(expectedText);
  if (rule.operator === 'not_contains') return !actualText.includes(expectedText);
  if (rule.operator === 'starts_with') return actualText.startsWith(expectedText);
  if (rule.operator === 'ends_with') return actualText.endsWith(expectedText);
  return false;
}

export function getPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path
    .split('.')
    .map((part) => part.trim())
    .filter(Boolean)) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      current = Number.isInteger(index) && index >= 0 ? current[index] : undefined;
      continue;
    }
    if (!isRecord(current)) return undefined;
    current = Object.prototype.hasOwnProperty.call(current, segment) ? current[segment] : undefined;
  }
  return current;
}

function primitiveEquals(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' || typeof right === 'number') {
    const leftNumber = numberValue(left);
    const rightNumber = numberValue(right);
    return leftNumber !== null && rightNumber !== null && leftNumber === rightNumber;
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') return left === right;
  const leftText = textValue(left);
  const rightText = textValue(right);
  return leftText !== null && rightText !== null && leftText === rightText;
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function textValue(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
