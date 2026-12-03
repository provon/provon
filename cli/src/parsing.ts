import { InvalidArgumentError } from 'commander';

/**
 * CLI argument and option parsing helpers.
 *
 * Kept small and free of side effects so command modules can import only
 * what they need without pulling in runtime dependencies.
 */

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function parseBooleanString(value: string): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new InvalidArgumentError('expected true or false');
}

export function stringOption(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function numberOption(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('expected a positive integer');
  }
  return parsed;
}

export function parseIntegerInRange(
  value: string,
  min: number,
  max: number,
  label = `between ${min} and ${max}`,
): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new InvalidArgumentError(`expected an integer ${label}`);
  }
  return parsed;
}

export function parseNumberInRange(
  value: string,
  min: number,
  max: number,
  label = `between ${min} and ${max}`,
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new InvalidArgumentError(`expected a number ${label}`);
  }
  return parsed;
}

export function parseTimestamp(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError('expected a non-negative Unix timestamp in milliseconds');
  }
  return parsed;
}

export function parseListLimit(value: string, max = 500): number {
  return parseIntegerInRange(value, 1, max, `from 1 to ${max}`);
}

export function parseBoundedNumber(value: string): number {
  return parseNumberInRange(value, 0, 1);
}

export function parseJsonObject(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new InvalidArgumentError(`${label} must be a valid JSON object.`);
}

export function expandHomePath(path: string, env: Record<string, string | undefined>): string {
  if (path === '~') return env['HOME'] ?? path;
  if (path.startsWith('~/')) return `${env['HOME'] ?? '~'}${path.slice(1)}`;
  return path;
}

export function collectString(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function collectKeyValue(
  value: string,
  previous: Record<string, string>,
): Record<string, string> {
  const separator = value.indexOf('=');
  const key = separator < 0 ? '' : value.slice(0, separator).trim();
  const itemValue = separator < 0 ? '' : value.slice(separator + 1).trim();
  if (!key || !itemValue) {
    throw new InvalidArgumentError('expected key=value');
  }
  return { ...previous, [key]: itemValue };
}
