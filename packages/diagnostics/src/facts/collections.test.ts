import { describe, expect, it } from 'vitest';
import { collectionCardinality, normalizeCollections, type FactCollection } from './collections.js';

describe('normalizeCollections', () => {
  it('treats an array as index-addressed members', () => {
    const collections = normalizeCollections({ orders: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const orders = collections.find((c) => c.path.join('.') === 'orders');
    expect(orders?.shape).toBe('array');
    expect(orders?.entityKey).toBe('order');
    expect(orders?.members.map((m) => m.key)).toEqual(['0', '1', '2']);
    expect(orders?.members[0]?.record).toEqual({ id: 1 });
  });

  it('treats a record map of records as key-addressed members', () => {
    const collections = normalizeCollections({
      variants: {
        a: { id: 'a', available: true },
        b: { id: 'b', available: false },
        c: { id: 'c', available: true },
      },
    });
    const variants = collections.find((c) => c.path.join('.') === 'variants');
    expect(variants?.shape).toBe('record_map');
    expect(variants?.entityKey).toBe('variant');
    expect(variants?.members.map((m) => m.key)).toEqual(['a', 'b', 'c']);
  });

  it('does not treat a flat scalar object as a collection', () => {
    const collections = normalizeCollections({
      id: 'variant-b',
      available: false,
      state: 'open',
    });
    // No array, and no record-valued entries → no collection at the root.
    expect(collections).toHaveLength(0);
  });

  it('locates the inner array collection inside an envelope object', () => {
    const collections = normalizeCollections({
      data: { items: [{ id: 1 }, { id: 2 }] },
    });
    const items = collections.find((c) => c.path.join('.') === 'data.items');
    expect(items?.shape).toBe('array');
    expect(items?.members).toHaveLength(2);
  });

  it('normalizes non-record array elements to empty records addressed by index', () => {
    const collections = normalizeCollections({ tags: ['alpha', 'beta', 'gamma'] });
    const tags = collections.find((c) => c.path.join('.') === 'tags');
    expect(tags?.shape).toBe('array');
    expect(tags?.members.map((m) => m.record)).toEqual([{}, {}, {}]);
  });
});

describe('collectionCardinality', () => {
  function variants(): FactCollection {
    return normalizeCollections({
      variants: {
        a: { id: 'a', available: true },
        b: { id: 'b', available: false },
        c: { id: 'c', available: true },
      },
    }).find((c) => c.path.join('.') === 'variants')!;
  }

  it('counts total members without a qualifier', () => {
    expect(collectionCardinality(variants())).toBe(3);
  });

  it('counts only members whose normalized field equals the qualifier value', () => {
    expect(collectionCardinality(variants(), { field: 'available', equals: true })).toBe(2);
  });

  it('counts zero when the qualifier field is absent on every member', () => {
    expect(collectionCardinality(variants(), { field: 'deleted', equals: true })).toBe(0);
  });

  it('counts an array collection by length', () => {
    const orders = normalizeCollections({ orders: [1, 2, 3, 4, 5] }).find(
      (c) => c.path.join('.') === 'orders',
    )!;
    expect(collectionCardinality(orders)).toBe(5);
  });
});
