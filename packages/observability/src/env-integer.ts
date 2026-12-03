/**
 * Cross-platform env-string parsing helpers shared by the Node self-hosted
 * server and the Cloudflare Worker config loaders.
 *
 * These functions deliberately depend on nothing platform-specific: they take
 * a plain object (a Node `process.env`-like record or a Worker bindings
 * object), push human-readable problems onto an `issues` array, and return the
 * caller-supplied default on invalid input. Callers decide which env names to
 * read and which platform to run on.
 *
 * The source is typed as `object` rather than `Record<string, unknown>` so
 * strongly-typed binding interfaces (e.g. Cloudflare's `Env`) can be passed
 * directly without an index-signature assertion.
 */

type EnvSource = object;

function readValue(source: EnvSource, name: string): unknown {
  return (source as Record<string, unknown>)[name];
}

/** Returns a trimmed, non-empty string value, or undefined when absent/blank. */
export function optionalString(source: EnvSource, name: string): string | undefined {
  const value = readValue(source, name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Core integer parser. Accepts a real number or a numeric string; absent,
 * null, or empty-string values fall back to `defaultValue` without an issue.
 * Invalid values push `message` and return `defaultValue`.
 */
export function integer(
  source: EnvSource,
  name: string,
  defaultValue: number,
  min: number,
  message: string,
  issues: string[],
): number {
  const value = readValue(source, name);
  if (value === undefined || value === null || value === '') return defaultValue;
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) {
    issues.push(message);
    return defaultValue;
  }
  return parsed;
}

/** Parses a positive integer (>=1). */
export function positiveInteger(
  source: EnvSource,
  name: string,
  defaultValue: number,
  issues: string[],
): number {
  return integer(source, name, defaultValue, 1, `${name}: must be a positive integer`, issues);
}

/** Parses a non-negative integer (>=0). */
export function nonNegativeInteger(
  source: EnvSource,
  name: string,
  defaultValue: number,
  issues: string[],
): number {
  return integer(source, name, defaultValue, 0, `${name}: must be a non-negative integer`, issues);
}
