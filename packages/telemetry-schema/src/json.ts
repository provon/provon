export type JsonObject = { [key: string]: JsonValue };

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export interface JsonValueLimits {
  maxDepth: number;
  maxNodes: number;
  maxArrayItems: number;
  maxObjectKeys: number;
  maxStringBytes: number;
  maxTotalStringBytes: number;
  maxJsonParseBytes: number;
}

export interface ToJsonValueOptions {
  limits?: Partial<JsonValueLimits>;
  /**
   * When a string looks like a JSON object/array but is malformed or over
   * budget, return null instead of preserving it as a plain string.
   */
  rejectInvalidJsonContainer?: boolean;
}

export interface JsonValueValidation {
  ok: boolean;
  reason: string | null;
}

export const DEFAULT_JSON_VALUE_LIMITS: JsonValueLimits = {
  maxDepth: 32,
  maxNodes: 8_192,
  maxArrayItems: 1_024,
  maxObjectKeys: 256,
  maxStringBytes: 256 * 1024,
  maxTotalStringBytes: 1024 * 1024,
  maxJsonParseBytes: 256 * 1024,
};

const FAST_PATH_MAX_CONTAINER_ITEMS = 16;
const FAST_JSON_PARSE_WITHOUT_DEPTH_SCAN_BYTES = 8 * 1024;
const FAST_PATH_MAX_STRING_CHARS = 1024;
// Covers common GenAI payloads: messages -> tool_calls -> function.arguments -> filters.
const FAST_PATH_MAX_DEPTH = 8;
const FAST_PATH_MAX_NODES = 256;
const OK: JsonValueValidation = Object.freeze({ ok: true, reason: null });

export function validateJsonValue(
  value: unknown,
  limits?: Partial<JsonValueLimits>,
): JsonValueValidation {
  if (value === null || typeof value === 'boolean') {
    if (limits?.maxNodes !== undefined && limits.maxNodes < 1) {
      return fail(`json node count exceeds ${limits.maxNodes}`);
    }
    return OK;
  }
  if (typeof value === 'number') {
    if (limits?.maxNodes !== undefined && limits.maxNodes < 1) {
      return fail(`json node count exceeds ${limits.maxNodes}`);
    }
    return Number.isFinite(value) ? OK : fail('json number must be finite');
  }

  const resolved = jsonValueLimits(limits);
  if (typeof value === 'string') {
    if (resolved.maxNodes < 1) return fail(`json node count exceeds ${resolved.maxNodes}`);
    return validateString(value, resolved, 0);
  }

  const fastValidation = validateFlatJsonValue(value, resolved);
  if (fastValidation) return fastValidation;

  const smallValidation = validateSmallJsonValue(value, resolved);
  if (smallValidation) return smallValidation;

  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  let totalStringBytes = 0;

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const current = frame.value;
    nodes += 1;
    if (nodes > resolved.maxNodes) return fail(`json node count exceeds ${resolved.maxNodes}`);
    if (frame.depth > resolved.maxDepth) return fail(`json depth exceeds ${resolved.maxDepth}`);

    if (current === null || typeof current === 'boolean') continue;

    if (typeof current === 'string') {
      const validation = validateString(current, resolved, totalStringBytes);
      if (!validation.ok) return validation;
      totalStringBytes += utf8ByteLength(current);
      continue;
    }

    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return fail('json number must be finite');
      continue;
    }

    if (Array.isArray(current)) {
      if (current.length > resolved.maxArrayItems) {
        return fail(`json array length exceeds ${resolved.maxArrayItems}`);
      }
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push({ value: current[i], depth: frame.depth + 1 });
      }
      continue;
    }

    if (typeof current === 'object') {
      if (!isPlainJsonObject(current)) return fail('json object must be a plain object');
      const record = current as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.length > resolved.maxObjectKeys) {
        return fail(`json object key count exceeds ${resolved.maxObjectKeys}`);
      }
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i]!;
        const validation = validateObjectKey(key, resolved, totalStringBytes);
        if (!validation.ok) return validation;
        totalStringBytes += utf8ByteLength(key);
        stack.push({ value: record[key], depth: frame.depth + 1 });
      }
      continue;
    }

    return fail(`unsupported json value type "${typeof current}"`);
  }

  return { ok: true, reason: null };
}

export function isJsonValue(value: unknown, limits?: Partial<JsonValueLimits>): value is JsonValue {
  return validateJsonValue(value, limits).ok;
}

function decodeMaybeJson(value: unknown, limits?: Partial<JsonValueLimits>): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!isJsonContainerString(trimmed)) return value;

  const resolved = jsonValueLimits(limits);
  const bytes = utf8ByteLength(trimmed);
  if (bytes > resolved.maxJsonParseBytes) return value;
  if (
    bytes > FAST_JSON_PARSE_WITHOUT_DEPTH_SCAN_BYTES &&
    !jsonContainerDepthWithinLimit(trimmed, resolved.maxDepth)
  ) {
    return value;
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

export function toJsonValue(value: unknown, options?: ToJsonValueOptions): JsonValue | null {
  const decoded = decodeMaybeJson(value, options?.limits);
  if (
    options?.rejectInvalidJsonContainer &&
    typeof value === 'string' &&
    isJsonContainerString(value.trim()) &&
    decoded === value
  ) {
    return null;
  }
  return isJsonValue(decoded, options?.limits) ? decoded : null;
}

/**
 * Deterministically serializes JSON with lexicographically sorted object keys
 * (byte-stable output for hashing, fingerprints and derived ids). Values
 * unsupported by JSON follow JSON.stringify semantics: object properties are
 * omitted and array entries become null.
 */
export function stableStringify(value: unknown): string {
  const serialized = stableJsonValue(value, false);
  if (serialized === undefined) throw new TypeError('value is not JSON serializable');
  return serialized;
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

function jsonValueLimits(limits?: Partial<JsonValueLimits>): JsonValueLimits {
  if (!limits || limits === DEFAULT_JSON_VALUE_LIMITS || Object.keys(limits).length === 0) {
    return DEFAULT_JSON_VALUE_LIMITS;
  }
  return { ...DEFAULT_JSON_VALUE_LIMITS, ...limits };
}

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function fail(reason: string): JsonValueValidation {
  return { ok: false, reason };
}

function validateFlatJsonValue(
  value: unknown,
  limits: JsonValueLimits,
): JsonValueValidation | null {
  if (Array.isArray(value)) return validateFlatArray(value, limits);
  if (value && typeof value === 'object') return validateFlatObject(value, limits);
  return null;
}

function validateSmallJsonValue(
  value: unknown,
  limits: JsonValueLimits,
): JsonValueValidation | null {
  const maxDepth = Math.min(FAST_PATH_MAX_DEPTH, limits.maxDepth);
  const maxNodes = Math.min(FAST_PATH_MAX_NODES, limits.maxNodes);
  const maxStringChars = fastPathStringCharLimit(limits);
  if (maxDepth < 0 || maxNodes < 1 || maxStringChars < 0) return null;

  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  let totalStringChars = 0;

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const current = frame.value;
    nodes += 1;
    if (nodes > limits.maxNodes) return fail(`json node count exceeds ${limits.maxNodes}`);
    if (nodes > maxNodes) return null;
    if (frame.depth > limits.maxDepth) return fail(`json depth exceeds ${limits.maxDepth}`);
    if (frame.depth > maxDepth) return null;

    if (current === null || typeof current === 'boolean') continue;
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return fail('json number must be finite');
      continue;
    }
    if (typeof current === 'string') {
      if (current.length > maxStringChars) return null;
      totalStringChars += current.length;
      if (totalStringChars * 4 > limits.maxTotalStringBytes) return null;
      continue;
    }

    if (Array.isArray(current)) {
      if (current.length > limits.maxArrayItems) {
        return fail(`json array length exceeds ${limits.maxArrayItems}`);
      }
      if (current.length > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push({ value: current[i], depth: frame.depth + 1 });
      }
      continue;
    }

    if (current && typeof current === 'object') {
      if (!isPlainJsonObject(current)) return fail('json object must be a plain object');
      const record = current as Record<string, unknown>;
      let keyCount = 0;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        keyCount += 1;
        if (keyCount > limits.maxObjectKeys) {
          return fail(`json object key count exceeds ${limits.maxObjectKeys}`);
        }
        if (keyCount > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
        if (key.length > maxStringChars) return null;
        totalStringChars += key.length;
        if (totalStringChars * 4 > limits.maxTotalStringBytes) return null;
        stack.push({ value: record[key], depth: frame.depth + 1 });
      }
      continue;
    }

    return fail(`unsupported json value type "${typeof current}"`);
  }

  return OK;
}

function validateFlatArray(
  value: readonly unknown[],
  limits: JsonValueLimits,
): JsonValueValidation | null {
  if (value.length > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
  if (value.length > limits.maxArrayItems) {
    return fail(`json array length exceeds ${limits.maxArrayItems}`);
  }
  if (1 + value.length > limits.maxNodes) {
    return fail(`json node count exceeds ${limits.maxNodes}`);
  }
  if (value.length > 0 && limits.maxDepth < 1) {
    return fail(`json depth exceeds ${limits.maxDepth}`);
  }

  let totalStringChars = 0;
  const maxStringChars = fastPathStringCharLimit(limits);
  for (const item of value) {
    const validation = validateFastPathPrimitiveJsonValue(
      item,
      limits,
      maxStringChars,
      totalStringChars,
    );
    if (validation === null) return null;
    if (!validation.ok) return validation;
    if (typeof item === 'string') totalStringChars += item.length;
  }
  return OK;
}

function validateFlatObject(value: object, limits: JsonValueLimits): JsonValueValidation | null {
  if (!isPlainJsonObject(value)) return fail('json object must be a plain object');
  const record = value as Record<string, unknown>;
  let keyCount = 0;
  let totalStringChars = 0;
  const maxStringChars = fastPathStringCharLimit(limits);

  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    keyCount += 1;
    if (keyCount > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
    if (keyCount > limits.maxObjectKeys) {
      return fail(`json object key count exceeds ${limits.maxObjectKeys}`);
    }
    if (1 + keyCount > limits.maxNodes) {
      return fail(`json node count exceeds ${limits.maxNodes}`);
    }
    if (limits.maxDepth < 1) {
      return fail(`json depth exceeds ${limits.maxDepth}`);
    }

    if (key.length > maxStringChars) return null;
    totalStringChars += key.length;
    if (totalStringChars * 4 > limits.maxTotalStringBytes) return null;

    const child = record[key];
    const valueValidation = validateFastPathPrimitiveJsonValue(
      child,
      limits,
      maxStringChars,
      totalStringChars,
    );
    if (valueValidation === null) return null;
    if (!valueValidation.ok) return valueValidation;
    if (typeof child === 'string') totalStringChars += child.length;
  }

  if (keyCount > limits.maxObjectKeys) {
    return fail(`json object key count exceeds ${limits.maxObjectKeys}`);
  }
  if (1 + keyCount > limits.maxNodes) {
    return fail(`json node count exceeds ${limits.maxNodes}`);
  }
  return OK;
}

function validateFastPathPrimitiveJsonValue(
  value: unknown,
  limits: JsonValueLimits,
  maxStringChars: number,
  currentTotalStringChars: number,
): JsonValueValidation | null {
  if (value === null || typeof value === 'boolean') return OK;
  if (typeof value === 'number')
    return Number.isFinite(value) ? OK : fail('json number must be finite');
  if (typeof value === 'string') {
    if (value.length > maxStringChars) return null;
    if ((currentTotalStringChars + value.length) * 4 > limits.maxTotalStringBytes) return null;
    return OK;
  }
  return null;
}

function validateString(
  value: string,
  limits: JsonValueLimits,
  currentTotalStringBytes: number,
): JsonValueValidation {
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes) {
    return fail(`json string exceeds ${limits.maxStringBytes} bytes`);
  }
  if (currentTotalStringBytes + bytes > limits.maxTotalStringBytes) {
    return fail(`json total string bytes exceed ${limits.maxTotalStringBytes}`);
  }
  return OK;
}

function validateObjectKey(
  value: string,
  limits: JsonValueLimits,
  currentTotalStringBytes: number,
): JsonValueValidation {
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes) {
    return fail(`json object key exceeds ${limits.maxStringBytes} bytes`);
  }
  if (currentTotalStringBytes + bytes > limits.maxTotalStringBytes) {
    return fail(`json total string bytes exceed ${limits.maxTotalStringBytes}`);
  }
  return OK;
}

function fastPathStringCharLimit(limits: JsonValueLimits): number {
  if (limits === DEFAULT_JSON_VALUE_LIMITS) return FAST_PATH_MAX_STRING_CHARS;
  return Math.min(
    FAST_PATH_MAX_STRING_CHARS,
    Math.floor(limits.maxStringBytes / 4),
    Math.floor(limits.maxTotalStringBytes / 4),
  );
}

function isJsonContainerString(value: string): boolean {
  return value.startsWith('{') || value.startsWith('[');
}

function isPlainJsonObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function jsonContainerDepthWithinLimit(value: string, maxDepth: number): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{' || char === '[') {
      depth += 1;
      if (depth > maxDepth) return false;
      continue;
    }
    if (char === '}' || char === ']') depth -= 1;
  }

  return true;
}
