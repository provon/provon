import {
  DEFAULT_JSON_VALUE_LIMITS,
  type JsonValue,
  type JsonValueLimits,
  utf8ByteLength,
} from '@provon/telemetry-schema/json';

export interface OtlpKv {
  key?: string;
  value?: OtlpAnyValue;
}

export interface OtlpAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKv[] };
  bytesValue?: string;
}

export interface OtlpAttributeLimits {
  maxAttributeCount: number;
  json: JsonValueLimits;
}

interface JsonBudget {
  nodes: number;
  totalStringBytes: number;
}

interface SmallJsonBudget {
  nodes: number;
  totalStringChars: number;
  failureReason: string | null;
}

type AttributeValue = JsonValue;
type AttributeValueResult = { ok: true; value: AttributeValue } | { ok: false; reason: string };
const SMALL_PATH_FALLBACK = Symbol('small-path-fallback');
type SmallPathResult = AttributeValue | typeof SMALL_PATH_FALLBACK;
const DIRECT_PRIMITIVE_FALLBACK = Symbol('direct-primitive-fallback');
const DIRECT_PRIMITIVE_INVALID = Symbol('direct-primitive-invalid');
type DirectPrimitiveResult =
  | AttributeValue
  | typeof DIRECT_PRIMITIVE_FALLBACK
  | typeof DIRECT_PRIMITIVE_INVALID;

export const DEFAULT_OTLP_ATTRIBUTE_LIMITS: OtlpAttributeLimits = {
  maxAttributeCount: 256,
  json: DEFAULT_JSON_VALUE_LIMITS,
};

const FAST_PATH_MAX_CONTAINER_ITEMS = 16;
const FAST_PATH_MAX_STRING_CHARS = 1024;
const FAST_PATH_MAX_DEPTH = 8;
const FAST_PATH_MAX_NODES = 256;
const UNSAFE_ATTRIBUTE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function otlpKvsToAttributeRecord(
  kvs: readonly OtlpKv[] | undefined,
  limits?: Partial<OtlpAttributeLimits>,
): Record<string, AttributeValue> {
  if (!Array.isArray(kvs) || kvs.length === 0) return {};
  const resolved = otlpAttributeLimits(limits);
  const out: Record<string, AttributeValue> = {};
  const count = Math.min(kvs.length, resolved.maxAttributeCount);
  const defaultJsonLimits = resolved.json === DEFAULT_JSON_VALUE_LIMITS;

  for (let i = 0; i < count; i += 1) {
    const kv = kvs[i];
    if (!kv || typeof kv.key !== 'string' || !attributeKeyIsSafe(kv.key)) continue;
    const primitive = defaultJsonLimits
      ? topLevelPrimitiveAnyValueDefaultDirect(kv.value)
      : topLevelPrimitiveAnyValueDirect(kv.value, resolved.json);
    if (primitive !== DIRECT_PRIMITIVE_FALLBACK) {
      if (primitive !== DIRECT_PRIMITIVE_INVALID) out[kv.key] = primitive;
      continue;
    }
    const converted = otlpContainerAnyValueToAttributeValue(kv.value, resolved.json);
    if (converted.ok) out[kv.key] = converted.value;
  }

  return out;
}

export function otlpAnyValueToAttributeValue(
  value: OtlpAnyValue | undefined,
  limits?: Partial<JsonValueLimits>,
): AttributeValueResult {
  const resolved = jsonLimits(limits);
  const primitive = topLevelPrimitiveAnyValueToJson(value, resolved);
  if (primitive) return primitive;
  return otlpContainerAnyValueToAttributeValue(value, resolved);
}

function otlpContainerAnyValueToAttributeValue(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
): AttributeValueResult {
  const flat = flatAnyValueToJson(value, limits);
  if (flat) return flat;
  const small = smallAnyValueToJson(value, limits);
  if (small) return small;
  return anyValueToJson(value, 0, { nodes: 0, totalStringBytes: 0 }, limits);
}

export function otlpAttributeLimits(limits?: Partial<OtlpAttributeLimits>): OtlpAttributeLimits {
  if (!limits || Object.keys(limits).length === 0) return DEFAULT_OTLP_ATTRIBUTE_LIMITS;
  return {
    maxAttributeCount: limits?.maxAttributeCount ?? DEFAULT_OTLP_ATTRIBUTE_LIMITS.maxAttributeCount,
    json: jsonLimits(limits?.json),
  };
}

function anyValueToJson(
  value: OtlpAnyValue | undefined,
  depth: number,
  budget: JsonBudget,
  limits: JsonValueLimits,
): AttributeValueResult {
  budget.nodes += 1;
  if (budget.nodes > limits.maxNodes) return fail(`json node count exceeds ${limits.maxNodes}`);
  if (depth > limits.maxDepth) return fail(`json depth exceeds ${limits.maxDepth}`);
  if (!value || typeof value !== 'object') return ok(null);

  if (value.stringValue !== undefined) return boundedString(value.stringValue, budget, limits);
  if (value.boolValue !== undefined) return ok(value.boolValue);
  if (value.intValue !== undefined) return ok(intValue(value.intValue) ?? 0);
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue)
      ? ok(value.doubleValue)
      : fail('json number must be finite');
  }

  const arrayValues = value.arrayValue?.values;
  if (Array.isArray(arrayValues)) {
    if (arrayValues.length > limits.maxArrayItems) {
      return fail(`json array length exceeds ${limits.maxArrayItems}`);
    }
    const out: AttributeValue[] = [];
    for (const child of arrayValues) {
      const converted = anyValueToJson(child, depth + 1, budget, limits);
      if (!converted.ok) return converted;
      out.push(converted.value);
    }
    return ok(out);
  }

  const kvValues = value.kvlistValue?.values;
  if (Array.isArray(kvValues)) {
    if (kvValues.length > limits.maxObjectKeys) {
      return fail(`json object key count exceeds ${limits.maxObjectKeys}`);
    }
    const out: Record<string, AttributeValue> = {};
    for (const kv of kvValues) {
      if (!kv || typeof kv.key !== 'string' || !attributeKeyIsSafe(kv.key)) continue;
      const key = boundedKey(kv.key, budget, limits);
      if (!key.ok) return key;
      const converted = anyValueToJson(kv.value, depth + 1, budget, limits);
      if (!converted.ok) return converted;
      out[kv.key] = converted.value;
    }
    return ok(out);
  }

  if (value.bytesValue !== undefined) return boundedString(value.bytesValue, budget, limits);
  return ok(null);
}

function flatAnyValueToJson(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
): AttributeValueResult | null {
  if (!value || typeof value !== 'object') return null;
  const arrayValues = value.arrayValue?.values;
  if (Array.isArray(arrayValues)) return flatArrayValueToJson(arrayValues, limits);
  const kvValues = value.kvlistValue?.values;
  if (Array.isArray(kvValues)) return flatKvlistValueToJson(kvValues, limits);
  return null;
}

function flatArrayValueToJson(
  values: readonly OtlpAnyValue[],
  limits: JsonValueLimits,
): AttributeValueResult | null {
  if (values.length > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
  if (values.length > limits.maxArrayItems) {
    return fail(`json array length exceeds ${limits.maxArrayItems}`);
  }
  if (1 + values.length > limits.maxNodes) {
    return fail(`json node count exceeds ${limits.maxNodes}`);
  }
  if (values.length > 0 && limits.maxDepth < 1) {
    return fail(`json depth exceeds ${limits.maxDepth}`);
  }

  const maxStringChars = fastPathStringCharLimit(limits);
  let totalStringChars = 0;
  const out: AttributeValue[] = [];
  for (const value of values) {
    const converted = fastPathPrimitiveAnyValueToJson(
      value,
      limits,
      maxStringChars,
      totalStringChars,
    );
    if (converted === null) return null;
    if (!converted.ok) return converted;
    if (value?.stringValue !== undefined) totalStringChars += value.stringValue.length;
    else if (value?.bytesValue !== undefined) totalStringChars += value.bytesValue.length;
    out.push(converted.value);
  }
  return ok(out);
}

function flatKvlistValueToJson(
  values: readonly OtlpKv[],
  limits: JsonValueLimits,
): AttributeValueResult | null {
  if (values.length > FAST_PATH_MAX_CONTAINER_ITEMS) return null;
  if (values.length > limits.maxObjectKeys) {
    return fail(`json object key count exceeds ${limits.maxObjectKeys}`);
  }
  if (values.length > 0 && limits.maxDepth < 1) {
    return fail(`json depth exceeds ${limits.maxDepth}`);
  }

  const maxStringChars = fastPathStringCharLimit(limits);
  let totalStringChars = 0;
  const out: Record<string, AttributeValue> = {};
  for (const kv of values) {
    if (!kv || typeof kv.key !== 'string' || !attributeKeyIsSafe(kv.key)) continue;
    if (kv.key.length > maxStringChars) return null;
    totalStringChars += kv.key.length;
    if (totalStringChars * 4 > limits.maxTotalStringBytes) return null;

    const converted = fastPathPrimitiveAnyValueToJson(
      kv.value,
      limits,
      maxStringChars,
      totalStringChars,
    );
    if (converted === null) return null;
    if (!converted.ok) return converted;
    if (kv.value?.stringValue !== undefined) totalStringChars += kv.value.stringValue.length;
    else if (kv.value?.bytesValue !== undefined) totalStringChars += kv.value.bytesValue.length;
    out[kv.key] = converted.value;
  }
  return ok(out);
}

function smallAnyValueToJson(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
): AttributeValueResult | null {
  const maxDepth = Math.min(FAST_PATH_MAX_DEPTH, limits.maxDepth);
  const maxNodes = Math.min(FAST_PATH_MAX_NODES, limits.maxNodes);
  const maxStringChars = fastPathStringCharLimit(limits);
  if (maxDepth < 0 || maxNodes < 1 || maxStringChars < 0) return null;
  const budget: SmallJsonBudget = { nodes: 0, totalStringChars: 0, failureReason: null };
  const converted = smallAnyValueToJsonValue(
    value,
    0,
    budget,
    limits,
    maxDepth,
    maxNodes,
    maxStringChars,
  );
  if (budget.failureReason) return fail(budget.failureReason);
  return converted === SMALL_PATH_FALLBACK ? null : ok(converted);
}

function smallAnyValueToJsonValue(
  value: OtlpAnyValue | undefined,
  depth: number,
  budget: SmallJsonBudget,
  limits: JsonValueLimits,
  maxDepth: number,
  maxNodes: number,
  maxStringChars: number,
): SmallPathResult {
  budget.nodes += 1;
  if (budget.nodes > limits.maxNodes) {
    return smallPathFail(budget, `json node count exceeds ${limits.maxNodes}`);
  }
  if (budget.nodes > maxNodes) return SMALL_PATH_FALLBACK;
  if (depth > limits.maxDepth) {
    return smallPathFail(budget, `json depth exceeds ${limits.maxDepth}`);
  }
  if (depth > maxDepth) return SMALL_PATH_FALLBACK;
  if (!value || typeof value !== 'object') return null;

  if (value.stringValue !== undefined) {
    return smallPathString(value.stringValue, budget, limits, maxStringChars);
  }
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return intValue(value.intValue) ?? 0;
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue)
      ? value.doubleValue
      : smallPathFail(budget, 'json number must be finite');
  }

  const arrayValues = value.arrayValue?.values;
  if (Array.isArray(arrayValues)) {
    if (arrayValues.length > limits.maxArrayItems) {
      return smallPathFail(budget, `json array length exceeds ${limits.maxArrayItems}`);
    }
    if (arrayValues.length > FAST_PATH_MAX_CONTAINER_ITEMS) return SMALL_PATH_FALLBACK;
    const out: AttributeValue[] = new Array(arrayValues.length);
    for (let i = 0; i < arrayValues.length; i += 1) {
      const converted = smallAnyValueToJsonValue(
        arrayValues[i],
        depth + 1,
        budget,
        limits,
        maxDepth,
        maxNodes,
        maxStringChars,
      );
      if (converted === SMALL_PATH_FALLBACK) return SMALL_PATH_FALLBACK;
      out[i] = converted;
    }
    return out;
  }

  const kvValues = value.kvlistValue?.values;
  if (Array.isArray(kvValues)) {
    if (kvValues.length > limits.maxObjectKeys) {
      return smallPathFail(budget, `json object key count exceeds ${limits.maxObjectKeys}`);
    }
    if (kvValues.length > FAST_PATH_MAX_CONTAINER_ITEMS) return SMALL_PATH_FALLBACK;
    const out: Record<string, AttributeValue> = {};
    for (const kv of kvValues) {
      if (!kv || typeof kv.key !== 'string' || !attributeKeyIsSafe(kv.key)) continue;
      if (!smallPathKey(kv.key, budget, limits, maxStringChars)) return SMALL_PATH_FALLBACK;
      const converted = smallAnyValueToJsonValue(
        kv.value,
        depth + 1,
        budget,
        limits,
        maxDepth,
        maxNodes,
        maxStringChars,
      );
      if (converted === SMALL_PATH_FALLBACK) return SMALL_PATH_FALLBACK;
      out[kv.key] = converted;
    }
    return out;
  }

  if (value.bytesValue !== undefined) {
    return smallPathString(value.bytesValue, budget, limits, maxStringChars);
  }
  return null;
}

function smallPathString(
  value: string,
  budget: SmallJsonBudget,
  limits: JsonValueLimits,
  maxStringChars: number,
): SmallPathResult {
  if (value.length > maxStringChars) return SMALL_PATH_FALLBACK;
  budget.totalStringChars += value.length;
  if (budget.totalStringChars * 4 > limits.maxTotalStringBytes) return SMALL_PATH_FALLBACK;
  return value;
}

function smallPathKey(
  value: string,
  budget: SmallJsonBudget,
  limits: JsonValueLimits,
  maxStringChars: number,
): boolean {
  if (value.length > maxStringChars) return false;
  budget.totalStringChars += value.length;
  return budget.totalStringChars * 4 <= limits.maxTotalStringBytes;
}

function smallPathFail(budget: SmallJsonBudget, reason: string): typeof SMALL_PATH_FALLBACK {
  budget.failureReason = reason;
  return SMALL_PATH_FALLBACK;
}

function attributeKeyIsSafe(value: string): boolean {
  return value.length > 0 && !UNSAFE_ATTRIBUTE_KEYS.has(value);
}

function fastPathPrimitiveAnyValueToJson(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
  maxStringChars: number,
  currentTotalStringChars: number,
): AttributeValueResult | null {
  if (!value || typeof value !== 'object') return ok(null);
  if (value.stringValue !== undefined) {
    return fastPathString(value.stringValue, limits, maxStringChars, currentTotalStringChars);
  }
  if (value.boolValue !== undefined) return ok(value.boolValue);
  if (value.intValue !== undefined) return ok(intValue(value.intValue) ?? 0);
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue)
      ? ok(value.doubleValue)
      : fail('json number must be finite');
  }
  if (value.bytesValue !== undefined) {
    return fastPathString(value.bytesValue, limits, maxStringChars, currentTotalStringChars);
  }
  return null;
}

function fastPathString(
  value: string,
  limits: JsonValueLimits,
  maxStringChars: number,
  currentTotalStringChars: number,
): AttributeValueResult | null {
  if (value.length > maxStringChars) return null;
  if ((currentTotalStringChars + value.length) * 4 > limits.maxTotalStringBytes) return null;
  return ok(value);
}

function topLevelPrimitiveAnyValueToJson(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
): AttributeValueResult | null {
  if (limits.maxNodes < 1) return fail(`json node count exceeds ${limits.maxNodes}`);
  if (!value || typeof value !== 'object') return ok(null);
  if (value.stringValue !== undefined) return boundedTopLevelString(value.stringValue, limits);
  if (value.boolValue !== undefined) return ok(value.boolValue);
  if (value.intValue !== undefined) return ok(intValue(value.intValue) ?? 0);
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue)
      ? ok(value.doubleValue)
      : fail('json number must be finite');
  }
  if (value.bytesValue !== undefined) return boundedTopLevelString(value.bytesValue, limits);
  return null;
}

function topLevelPrimitiveAnyValueDirect(
  value: OtlpAnyValue | undefined,
  limits: JsonValueLimits,
): DirectPrimitiveResult {
  if (limits.maxNodes < 1) return DIRECT_PRIMITIVE_INVALID;
  if (!value || typeof value !== 'object') return null;
  if (value.stringValue !== undefined)
    return boundedTopLevelStringDirect(value.stringValue, limits);
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return intValue(value.intValue) ?? 0;
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue) ? value.doubleValue : DIRECT_PRIMITIVE_INVALID;
  }
  if (value.bytesValue !== undefined) return boundedTopLevelStringDirect(value.bytesValue, limits);
  return DIRECT_PRIMITIVE_FALLBACK;
}

function topLevelPrimitiveAnyValueDefaultDirect(
  value: OtlpAnyValue | undefined,
): DirectPrimitiveResult {
  if (!value || typeof value !== 'object') return null;
  if (value.stringValue !== undefined) {
    return value.stringValue.length <= FAST_PATH_MAX_STRING_CHARS
      ? value.stringValue
      : boundedTopLevelStringDirect(value.stringValue, DEFAULT_JSON_VALUE_LIMITS);
  }
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return intValue(value.intValue) ?? 0;
  if (value.doubleValue !== undefined) {
    return Number.isFinite(value.doubleValue) ? value.doubleValue : DIRECT_PRIMITIVE_INVALID;
  }
  if (value.bytesValue !== undefined) {
    return value.bytesValue.length <= FAST_PATH_MAX_STRING_CHARS
      ? value.bytesValue
      : boundedTopLevelStringDirect(value.bytesValue, DEFAULT_JSON_VALUE_LIMITS);
  }
  return DIRECT_PRIMITIVE_FALLBACK;
}

function boundedTopLevelString(value: string, limits: JsonValueLimits): AttributeValueResult {
  if (value.length <= fastPathStringCharLimit(limits)) return ok(value);
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes)
    return fail(`json string exceeds ${limits.maxStringBytes} bytes`);
  if (bytes > limits.maxTotalStringBytes) {
    return fail(`json total string bytes exceed ${limits.maxTotalStringBytes}`);
  }
  return ok(value);
}

function boundedTopLevelStringDirect(
  value: string,
  limits: JsonValueLimits,
): DirectPrimitiveResult {
  if (value.length <= fastPathStringCharLimit(limits)) return value;
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes || bytes > limits.maxTotalStringBytes) {
    return DIRECT_PRIMITIVE_INVALID;
  }
  return value;
}

function boundedString(
  value: string,
  budget: JsonBudget,
  limits: JsonValueLimits,
): AttributeValueResult {
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes)
    return fail(`json string exceeds ${limits.maxStringBytes} bytes`);
  budget.totalStringBytes += bytes;
  if (budget.totalStringBytes > limits.maxTotalStringBytes) {
    return fail(`json total string bytes exceed ${limits.maxTotalStringBytes}`);
  }
  return ok(value);
}

function boundedKey(
  value: string,
  budget: JsonBudget,
  limits: JsonValueLimits,
): { ok: true } | { ok: false; reason: string } {
  const bytes = utf8ByteLength(value);
  if (bytes > limits.maxStringBytes)
    return fail(`json object key exceeds ${limits.maxStringBytes} bytes`);
  budget.totalStringBytes += bytes;
  if (budget.totalStringBytes > limits.maxTotalStringBytes) {
    return fail(`json total string bytes exceed ${limits.maxTotalStringBytes}`);
  }
  return { ok: true };
}

function intValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return null;
}

function ok(value: AttributeValue): AttributeValueResult {
  return { ok: true, value };
}

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

function jsonLimits(limits: Partial<JsonValueLimits> | undefined): JsonValueLimits {
  if (!limits || limits === DEFAULT_JSON_VALUE_LIMITS || Object.keys(limits).length === 0) {
    return DEFAULT_JSON_VALUE_LIMITS;
  }
  return { ...DEFAULT_JSON_VALUE_LIMITS, ...(limits ?? {}) };
}

function fastPathStringCharLimit(limits: JsonValueLimits): number {
  if (limits === DEFAULT_JSON_VALUE_LIMITS) return FAST_PATH_MAX_STRING_CHARS;
  return Math.min(
    FAST_PATH_MAX_STRING_CHARS,
    Math.floor(limits.maxStringBytes / 4),
    Math.floor(limits.maxTotalStringBytes / 4),
  );
}
