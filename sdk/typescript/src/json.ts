import { ProvonError } from './errors.js';
import type { JsonValue } from './types.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function invalidJsonInput(path: string, message: string): ProvonError {
  return new ProvonError(`${path} ${message}.`, { code: 'invalid_request' });
}

/**
 * 校验并复制为纯 JSON 值。
 *
 * 只接受 null、boolean、有限 number、string、数组和纯对象；`undefined` 对象属性会被
 * 忽略，数组里的 `undefined`、非有限数、bigint、函数、symbol、非纯对象（如 Date / URL /
 * Map / Set）和循环引用都抛出 `invalid_request`。
 */
export function normalizeJson(value: unknown, path = 'value'): JsonValue {
  const normalized = normalizeValue(value, path, false, new Set<object>());
  if (normalized === undefined) throw invalidJsonInput(path, 'must be a JSON value');
  return normalized;
}

function normalizeValue(
  value: unknown,
  path: string,
  inArray: boolean,
  ancestors: Set<object>,
): JsonValue | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalidJsonInput(path, 'must be a finite number');
    return Object.is(value, -0) ? 0 : value;
  }
  if (value === undefined) {
    if (inArray) throw invalidJsonInput(path, 'must be a JSON value');
    return undefined;
  }
  if (typeof value !== 'object') {
    throw invalidJsonInput(path, `is not JSON serializable (${typeof value})`);
  }
  if (ancestors.has(value)) throw invalidJsonInput(path, 'contains a circular reference');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        const normalized = normalizeValue(item, `${path}[${index}]`, true, ancestors);
        if (normalized === undefined)
          throw invalidJsonInput(`${path}[${index}]`, 'must be a JSON value');
        return normalized;
      });
    }
    if (!isRecord(value)) {
      throw invalidJsonInput(path, 'must be a plain JSON value');
    }
    const result: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value)) {
      const normalized = normalizeValue(value[key], `${path}.${key}`, false, ancestors);
      if (normalized === undefined) continue;
      // defineProperty keeps keys such as "__proto__" as ordinary own properties.
      Object.defineProperty(result, key, {
        value: normalized,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * 按服务端 action hash 规则输出确定性 JSON：对象 key 按 UTF-16 code unit 排序，
 * 无多余空白；仅接受已规范化的 JsonValue。
 */
export function stringifyJson(value: JsonValue): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stringifyJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const properties = keys.map((key) => `${JSON.stringify(key)}:${stringifyJson(value[key]!)}`);
  return `{${properties.join(',')}}`;
}
