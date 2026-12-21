/**
 * Canonical action identity shared with the server. The server hashes
 * `{ kind, name, arguments ?? {} }` with lexicographically sorted object keys;
 * clients recompute it to verify the echoed verdict belongs to the action they
 * asked about.
 */
export function stableStringify(value: unknown): string {
  const serialized = stableJsonValue(value, false);
  if (serialized === undefined) throw new TypeError('value is not JSON serializable');
  return serialized;
}

export async function computeActionHash(action: {
  kind: string;
  name: string;
  arguments?: unknown;
}): Promise<string> {
  const canonical = stableStringify({
    kind: action.kind,
    name: action.name.trim(),
    arguments: action.arguments ?? {},
  });
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  return `sha256:${hex}`;
}

function stableJsonValue(value: unknown, inArray: boolean): string | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'bigint') throw new TypeError('BigInt is not JSON serializable');
  if (typeof value !== 'object') return inArray ? 'null' : undefined;
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonValue(item, true) ?? 'null').join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const properties: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const child = stableJsonValue(record[key], false);
    if (child !== undefined) properties.push(`${JSON.stringify(key)}:${child}`);
  }
  return `{${properties.join(',')}}`;
}
