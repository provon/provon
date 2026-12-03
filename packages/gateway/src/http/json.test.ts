import { describe, expect, it } from 'vitest';
import {
  arrayValue,
  booleanValue,
  compactObject,
  isRecord,
  numberValue,
  parseJsonRecord,
  parseObject,
  recordValue,
  stringArray,
  stringValue,
  sumOptionalNumbers,
} from './json.js';

describe('HTTP JSON value readers', () => {
  it('parses JSON object text and rejects everything else', () => {
    expect(parseJsonRecord('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonRecord('not json')).toBeNull();
    expect(parseJsonRecord('[1,2]')).toBeNull();
    expect(parseJsonRecord('null')).toBeNull();
  });

  it('reads records and treats arrays and primitives as absent', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);
    expect(isRecord(0)).toBe(false);
    expect(recordValue({ a: 1 })).toEqual({ a: 1 });
    expect(recordValue([])).toBeNull();
    expect(recordValue(null)).toBeNull();
  });

  it('parses objects from text, records and anything else', () => {
    expect(parseObject('{"a":1}')).toEqual({ a: 1 });
    expect(parseObject({ a: 1 })).toEqual({ a: 1 });
    expect(parseObject('nope')).toEqual({});
    expect(parseObject(42)).toEqual({});
  });

  it('treats an empty string as absent but keeps whitespace', () => {
    expect(stringValue('')).toBeUndefined();
    expect(stringValue(null)).toBeUndefined();
    expect(stringValue(' ')).toBe(' ');
  });

  it('reads finite numbers and booleans only', () => {
    expect(numberValue(0)).toBe(0);
    expect(numberValue(Number.NaN)).toBeUndefined();
    expect(numberValue('1')).toBeUndefined();
    expect(booleanValue(false)).toBe(false);
    expect(booleanValue('true')).toBeUndefined();
  });

  it('normalizes arrays and string arrays', () => {
    expect(arrayValue([1, 2])).toEqual([1, 2]);
    expect(arrayValue('nope')).toEqual([]);
    expect(stringArray('one')).toEqual(['one']);
    expect(stringArray(['one', 2, 'three'])).toEqual(['one', 'three']);
    expect(stringArray([])).toBeUndefined();
    expect(stringArray(42)).toBeUndefined();
  });

  it('drops undefined object fields and blank optional sums', () => {
    expect(compactObject({ a: 1, b: undefined, c: null })).toEqual({ a: 1, c: null });
    expect(sumOptionalNumbers([1, undefined, 2])).toBe(3);
    expect(sumOptionalNumbers([undefined])).toBeUndefined();
  });
});
