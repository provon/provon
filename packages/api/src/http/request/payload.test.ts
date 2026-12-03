import { describe, expect, it } from 'vitest';
import {
  isRecord,
  optionalQuery,
  optionalString,
  parseIntegerQuery,
  readJsonObject,
  requiredString,
  stringArrayField,
} from './payload.js';

describe('optionalString', () => {
  it('trims non-empty strings', () => {
    expect(optionalString('  value  ')).toBe('value');
  });

  it('returns null for blank strings and non-strings', () => {
    expect(optionalString('   ')).toBeNull();
    expect(optionalString(null)).toBeNull();
    expect(optionalString(42)).toBeNull();
  });
});

describe('isRecord', () => {
  it('accepts plain objects only', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });
});

describe('requiredString', () => {
  it('returns the trimmed value when present', () => {
    expect(requiredString({ name: ' hi ' }, 'name')).toBe('hi');
  });

  it('returns a 400 response when missing or blank', async () => {
    const response = requiredString({ name: '  ' }, 'name');
    expect(response).toBeInstanceOf(Response);
    const body = await (response as Response).json();
    expect((response as Response).status).toBe(400);
    expect(body).toEqual({
      error: { code: 'FIELD_REQUIRED', message: 'name is required.', details: {} },
    });
  });
});

describe('readJsonObject', () => {
  it('parses a JSON object body', async () => {
    const request = new Request('https://example.test', {
      method: 'POST',
      body: JSON.stringify({ a: 1 }),
    });
    expect(await readJsonObject(request)).toEqual({ a: 1 });
  });

  it('rejects invalid JSON', async () => {
    const request = new Request('https://example.test', { method: 'POST', body: 'not json' });
    const response = await readJsonObject(request);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(400);
    expect((await (response as Response).json()).error.code).toBe('INVALID_JSON');
  });

  it('rejects an empty body unless allowEmpty is set', async () => {
    const required = await readJsonObject(
      new Request('https://example.test', { method: 'POST', body: '  ' }),
    );
    expect((required as Response).status).toBe(400);
    expect((await (required as Response).json()).error.code).toBe('INVALID_JSON');

    const optional = await readJsonObject(
      new Request('https://example.test', { method: 'POST', body: '  ' }),
      { allowEmpty: true },
    );
    expect(optional).toEqual({});
  });

  it('rejects non-object JSON', async () => {
    const request = new Request('https://example.test', { method: 'POST', body: '[1,2]' });
    const response = await readJsonObject(request);
    expect((response as Response).status).toBe(400);
    expect((await (response as Response).json()).error.code).toBe('INVALID_REQUEST');
  });
});

describe('stringArrayField', () => {
  it('trims, drops blanks and deduplicates', () => {
    expect(stringArrayField([' a ', 'b', 'a', '', 3])).toEqual(['a', 'b']);
  });

  it('returns an empty array for non-arrays', () => {
    expect(stringArrayField('a,b')).toEqual([]);
  });
});

describe('optionalQuery', () => {
  it('normalizes blank values to undefined', () => {
    expect(optionalQuery('  x ')).toBe('x');
    expect(optionalQuery('   ')).toBeUndefined();
    expect(optionalQuery(undefined)).toBeUndefined();
  });
});

describe('parseIntegerQuery', () => {
  const opts = { field: 'limit', fallback: 100, min: 1, max: 1000 };

  it('falls back when absent', () => {
    expect(parseIntegerQuery(undefined, opts)).toBe(100);
  });

  it('accepts in-range integers', () => {
    expect(parseIntegerQuery('25', opts)).toBe(25);
  });

  it('rejects out-of-range and non-integer values', async () => {
    for (const value of ['0', '1001', 'abc', '1.5']) {
      const response = parseIntegerQuery(value, opts);
      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(400);
    }
  });
});
