import { stableJson, isRecord } from '../../json.js';
export function errorSignature(value: unknown): string | null {
  const text = typeof value === 'string' ? value : stableJson(value);
  if (!text) return null;
  if (!looksLikeErrorPayload(text)) return null;
  const normalized = text.trim().slice(0, 2000).toLowerCase();
  return normalized
    .replace(/[0-9a-f]{8,}/g, '<hex>')
    .replace(/\d+/g, '<num>')
    .replace(/\s+/g, ' ');
}

const ERROR_KEYWORD =
  /(error|exception|failed|failure|traceback|timeout|timed out|unauthorized|forbidden)/i;

/**
 * Keyword match alone flags successful JSON that merely carries an `"error":
 * null` field. When the payload parses to an object, require the error signal
 * to be substantive: a non-empty `error` value, or no explicit success marker.
 */
function looksLikeErrorPayload(text: string): boolean {
  const trimmed = text.trim();
  const parsed = parseJsonObject(trimmed);
  if (parsed) {
    const record = parsed as Record<string, unknown>;
    const errorValue = record.error ?? record.Error;
    if (
      errorValue === null ||
      errorValue === false ||
      errorValue === '' ||
      errorValue === undefined
    ) {
      if (record.ok === true || record.success === true || record.status === 'ok') return false;
      // A present-but-empty error field with no other keyword: no error.
      if (record.error !== undefined || record.Error !== undefined) {
        const { error: _omit, Error: _omitUpper, ...rest } = record;
        return ERROR_KEYWORD.test(stableJson(rest));
      }
    }
  }
  return ERROR_KEYWORD.test(trimmed);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
