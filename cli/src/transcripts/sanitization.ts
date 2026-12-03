import type { JsonValue } from '@provon/telemetry-schema/json';

export interface TranscriptSanitizationOptions {
  maxStringChars?: number;
  maxArrayItems?: number;
  maxObjectKeys?: number;
  maxDepth?: number;
}

const DEFAULT_MAX_STRING_CHARS = 32_000;
const DEFAULT_MAX_ARRAY_ITEMS = 100;
const DEFAULT_MAX_OBJECT_KEYS = 100;
const DEFAULT_MAX_DEPTH = 8;
const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_RE =
  /(^|[._-])(api[_-]?key|auth(?:orization)?|bearer|cookie|credential|password|private[_-]?key|refresh[_-]?token|secret|token)([._-]|$)/i;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[opsu]_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
];

export function sanitizeTranscriptValue(
  value: unknown,
  options: TranscriptSanitizationOptions = {},
): JsonValue {
  return sanitizeValue(value, normalizeOptions(options), 0, null);
}

export function sanitizeTranscriptText(
  value: string,
  options: TranscriptSanitizationOptions = {},
): string {
  const normalized = normalizeOptions(options);
  return truncateString(redactSecrets(value), normalized.maxStringChars);
}

function sanitizeValue(
  value: unknown,
  options: Required<TranscriptSanitizationOptions>,
  depth: number,
  key: string | null,
): JsonValue {
  if (key && SENSITIVE_KEY_RE.test(key)) return REDACTED;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string')
    return truncateString(redactSecrets(value), options.maxStringChars);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return String(value);
  if (depth >= options.maxDepth) return '[Truncated: max depth reached]';

  if (Array.isArray(value)) {
    const out = value
      .slice(0, options.maxArrayItems)
      .map((item) => sanitizeValue(item, options, depth + 1, null));
    if (value.length > options.maxArrayItems) {
      out.push(`[Truncated: ${value.length - options.maxArrayItems} more items]`);
    }
    return out;
  }

  const record = value as Record<string, unknown>;
  const entries = Object.entries(record).slice(0, options.maxObjectKeys);
  const out: Record<string, JsonValue> = {};
  for (const [childKey, childValue] of entries) {
    out[childKey] = sanitizeValue(childValue, options, depth + 1, childKey);
  }
  const omitted = Object.keys(record).length - entries.length;
  if (omitted > 0) out.__provon_truncated_keys = omitted;
  return out;
}

function redactSecrets(value: string): string {
  let redacted = value;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }
  return redacted;
}

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n[Truncated: ${value.length - maxChars} chars]`;
}

function normalizeOptions(
  options: TranscriptSanitizationOptions,
): Required<TranscriptSanitizationOptions> {
  return {
    maxStringChars: positiveInteger(options.maxStringChars, DEFAULT_MAX_STRING_CHARS),
    maxArrayItems: positiveInteger(options.maxArrayItems, DEFAULT_MAX_ARRAY_ITEMS),
    maxObjectKeys: positiveInteger(options.maxObjectKeys, DEFAULT_MAX_OBJECT_KEYS),
    maxDepth: positiveInteger(options.maxDepth, DEFAULT_MAX_DEPTH),
  };
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
