import { describe, expect, it, vi } from 'vitest';
import { reconcileColumnOrderIds } from './table-preferences';

vi.mock('$app/environment', () => ({ browser: false }));

const conversationColumns = [
  { id: 'conversationId' },
  { id: 'input' },
  { id: 'output' },
  { id: 'startedAt' },
  { id: 'latency' },
];

describe('reconcileColumnOrderIds', () => {
  it('inserts newly declared columns after their declared neighbor instead of appending them', () => {
    expect(
      reconcileColumnOrderIds(['conversationId', 'startedAt', 'latency'], conversationColumns),
    ).toEqual(['conversationId', 'input', 'output', 'startedAt', 'latency']);
  });

  it('preserves a custom stored order while placing new columns relative to declared neighbors', () => {
    const columns = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];

    expect(reconcileColumnOrderIds(['d', 'a', 'c'], columns)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('inserts new leading columns at the start and drops unknown or duplicate ids', () => {
    const columns = [{ id: 'new' }, { id: 'a' }, { id: 'b' }];

    expect(reconcileColumnOrderIds(['a', 'a', 'missing'], columns)).toEqual(['new', 'a', 'b']);
  });

  it('returns null for non-array stored orders and the declared order for an empty order', () => {
    expect(reconcileColumnOrderIds(undefined, conversationColumns)).toBeNull();
    expect(reconcileColumnOrderIds('bad', conversationColumns)).toBeNull();
    expect(reconcileColumnOrderIds([], conversationColumns)).toEqual([
      'conversationId',
      'input',
      'output',
      'startedAt',
      'latency',
    ]);
  });
});
