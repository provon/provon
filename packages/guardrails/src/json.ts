import { stableStringify, toJsonValue, type JsonValue } from '@provon/telemetry-schema';

const JSON_OVER_BUDGET = '[provon:json_over_budget]';

/**
 * Stable JSON text for a guardrail input. A string that itself carries a JSON
 * container (or a JSON primitive) is parsed and re-serialized so equivalent
 * forms hash equally; non-JSON prose is returned as-is. Structured input beyond
 * the JSON value budget is replaced by an explicit marker rather than truncated.
 */
export function stableJson(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = toJsonValue(trimmed, { rejectInvalidJsonContainer: true });
      return parsed === null ? value : stableStringify(parsed);
    }
    const primitive = parseJsonPrimitive(trimmed);
    return primitive ? stableStringify(primitive.value) : value;
  }
  return boundedStableJson(value) ?? JSON_OVER_BUDGET;
}

export function boundedStableJson(value: unknown): string | null {
  if (value === null) return 'null';
  const jsonValue = toJsonValue(value);
  return jsonValue === null ? null : stableStringify(jsonValue);
}

export function boundedJsonStringLength(value: unknown, overflowLength: number): number {
  return boundedStableJson(value)?.length ?? overflowLength;
}

export async function hashText(text: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    return `sha256:${hex}`;
  }
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `hash:${(hash >>> 0).toString(16)}`;
}

function parseJsonPrimitive(value: string): {
  value: JsonValue;
} | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed === null) return { value: null };
    const jsonValue = toJsonValue(parsed);
    return jsonValue === null ? null : { value: jsonValue };
  } catch {
    return null;
  }
}

export function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
