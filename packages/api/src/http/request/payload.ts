import { badRequestResponse } from '../hono/responses.js';

/**
 * Shared request-payload primitives for API route modules.
 *
 * These helpers follow the **`Response`-returning** convention: a validation
 * failure produces a ready-to-return error `Response` rather than throwing.
 * Callers narrow with {@link isResponse} (or `instanceof Response`) and return
 * early.
 *
 * Route groups that model validation failures as *domain* errors — notably
 * `workspace/`, which throws `WorkspaceValidationError` and funnels everything
 * through `workspaceErrorResponse` — use the throwing variants in
 * `workspace/shared/request-parsing.ts` instead. Do not mix the two styles
 * within one route module.
 */

export function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a request body that must be a JSON object.
 *
 * An empty body is rejected with `INVALID_JSON` unless `allowEmpty` is set, in
 * which case it resolves to `{}` — used by PATCH-style endpoints where every
 * field is optional.
 */
export async function readJsonObject(
  request: Request,
  options: { allowEmpty?: boolean } = {},
): Promise<Record<string, unknown> | Response> {
  let payload: unknown;
  try {
    const text = await request.text();
    if (!text.trim()) {
      return options.allowEmpty
        ? {}
        : badRequestResponse('Request body is required', 'INVALID_JSON');
    }
    payload = JSON.parse(text);
  } catch {
    return badRequestResponse('Request body must be valid JSON', 'INVALID_JSON');
  }
  if (!isRecord(payload)) {
    return badRequestResponse('Request body must be a JSON object', 'INVALID_REQUEST');
  }
  return payload;
}

/** Trimmed non-empty string, or `null` when absent/blank/not a string. */
export function optionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Trimmed non-empty string from an arbitrary value, or a 400 `Response`. */
export function requiredStringValue(value: unknown, field: string): string | Response {
  const text = optionalString(value);
  if (!text) return badRequestResponse(`${field} is required.`, 'FIELD_REQUIRED');
  return text;
}

/** Trimmed non-empty string from `body[field]`, or a 400 `Response`. */
export function requiredString(body: Record<string, unknown>, field: string): string | Response {
  return requiredStringValue(body[field], field);
}

/** Trimmed non-empty query-string value, or `undefined`. */
export function optionalQuery(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Deduplicated, trimmed strings from a string array. Non-arrays yield `[]`. */
export function stringArrayField(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

/** Bounded positive integer from a query-string value, or a 400 `Response`. */
export function parseIntegerQuery(
  value: string | undefined,
  options: { field: string; fallback: number; min: number; max: number },
): number | Response {
  if (value === undefined) return options.fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < options.min || parsed > options.max) {
    return badRequestResponse(
      `${options.field} must be an integer between ${options.min} and ${options.max}.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return parsed;
}
