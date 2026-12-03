import { describe, expect, it } from 'vitest';
import { extractClaimFilters, structuredCounts, countClaim } from './counts.js';
import { compileVocabulary } from './vocabulary.js';
import { compileLexicon } from '../lexicon/types.js';
import { BUILTIN_LEXICON_TABLES } from '../lexicon/defaults.js';

const vocab = compileVocabulary(compileLexicon(BUILTIN_LEXICON_TABLES));

const pairs = (text: string): Array<[string, string]> =>
  extractClaimFilters(text).map((f) => [f.field, f.value]);

describe('extractClaimFilters', () => {
  it('skips an optional article before the field', () => {
    expect(pairs('for the color red')).toEqual([['color', 'red']]);
    expect(pairs('for a color red')).toEqual([['color', 'red']]);
  });

  it('reads filters without an article', () => {
    expect(pairs('for color red')).toEqual([['color', 'red']]);
    expect(pairs('with status pending')).toEqual([['status', 'pending']]);
    expect(pairs('by type ticket')).toEqual([['type', 'ticket']]);
  });

  it('extracts multiple filters in one claim', () => {
    expect(pairs('for the color red with status active')).toEqual([
      ['color', 'red'],
      ['status', 'active'],
    ]);
  });

  it('discards discourse fields', () => {
    expect(pairs('for this user')).toEqual([]);
  });

  it('reads a filter whose value is wrapped in markdown emphasis', () => {
    expect(pairs('For the color **red**, there are two options')).toEqual([['color', 'red']]);
  });
});

const arrayPayload = {
  variants: [
    { id: 'a', available: true },
    { id: 'b', available: false },
    { id: 'c', available: true },
  ],
};
const mapPayload = {
  variants: {
    a: { id: 'a', available: true },
    b: { id: 'b', available: false },
    c: { id: 'c', available: true },
  },
};

describe('structuredCounts — cardinality and member filter', () => {
  it('emits a full cardinality and an availability member filter for an array', () => {
    const counts = structuredCounts(arrayPayload, vocab).filter(
      (c) => c.path.join('.') === 'variants',
    );
    const total = counts.find((c) => c.memberFilter === null);
    const available = counts.find((c) => c.memberFilter !== null);
    expect(total).toMatchObject({ count: 3, memberShape: 'array' });
    expect(available).toMatchObject({
      count: 2,
      memberShape: 'array',
      memberFilter: { field: 'available', equals: true },
    });
    // No synthetic "available" path tail: every count addresses the real container.
    expect(counts.every((c) => c.path.join('.') === 'variants')).toBe(true);
  });

  it('emits both counts for a record map (cardinality was previously missing)', () => {
    const counts = structuredCounts(mapPayload, vocab).filter(
      (c) => c.path.join('.') === 'variants',
    );
    const total = counts.find((c) => c.memberFilter === null);
    const available = counts.find((c) => c.memberFilter !== null);
    expect(total).toMatchObject({ count: 3, memberShape: 'record_map' });
    expect(available).toMatchObject({
      count: 2,
      memberShape: 'record_map',
      memberFilter: { field: 'available', equals: true },
    });
    expect(counts.every((c) => c.path.join('.') === 'variants')).toBe(true);
  });

  it('emits only the cardinality when members expose no availability field', () => {
    const counts = structuredCounts({ items: [{ id: 'a' }, { id: 'b' }] }, vocab).filter(
      (c) => c.path.join('.') === 'items',
    );
    expect(counts).toHaveLength(1);
    expect(counts[0]).toMatchObject({ count: 2, memberFilter: null });
  });
});

describe('countClaim — availability adjective', () => {
  it('flags a leading availability adjective and keeps the compound head', () => {
    expect(
      countClaim('Currently, there are 11 available T-shirt options in our store', vocab),
    ).toMatchObject({ count: 11, headKey: 't-shirt', memberFilterRequested: true });
  });

  it('treats a plain total claim as unfiltered', () => {
    expect(countClaim('There are 12 variants', vocab)).toMatchObject({
      count: 12,
      headKey: 'variant',
      memberFilterRequested: false,
    });
  });
});
