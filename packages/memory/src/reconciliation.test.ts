import { describe, expect, it } from 'vitest';
import {
  MEMORY_RECONCILIATION_MAX_ARCHIVES,
  MEMORY_RECONCILIATION_MAX_CREATES,
  parseMemoryReconciliation,
} from './reconciliation.js';

const createOp = (overrides: Record<string, unknown> = {}) => ({
  op: 'create',
  kind: 'workflow',
  content: 'Run the database migration before the test suite.',
  confidence: 0.9,
  citations: [{ conversationId: 'c1', excerpt: 'always migrate before tests' }],
  ...overrides,
});

describe('parseMemoryReconciliation', () => {
  it('parses create and archive operations with their raw indices', () => {
    const parsed = parseMemoryReconciliation(
      JSON.stringify({
        ops: [
          createOp(),
          {
            op: 'archive',
            id: 'mem_dup',
            reason: 'duplicate',
            duplicateOf: 'mem_keep',
          },
          {
            op: 'archive',
            id: 'mem_old',
            reason: 'superseded',
            citations: [{ conversationId: 'c1', excerpt: 'we moved to pnpm' }],
          },
        ],
      }),
    );

    expect(parsed.rejected).toEqual([]);
    expect(parsed.operations.map((entry) => entry.index)).toEqual([0, 1, 2]);
    expect(parsed.operations[0]!.operation).toMatchObject({
      op: 'create',
      candidate: { kind: 'workflow', content: 'Run the database migration before the test suite.' },
    });
    expect(parsed.operations[1]!.operation).toEqual({
      op: 'archive',
      memoryId: 'mem_dup',
      reason: 'duplicate',
      duplicateOf: 'mem_keep',
    });
    expect(parsed.operations[2]!.operation).toMatchObject({
      op: 'archive',
      memoryId: 'mem_old',
      reason: 'superseded',
      citations: [{ conversationId: 'c1', excerpt: 'we moved to pnpm' }],
    });
  });

  it('accepts the memoryId mirror field for archive ids', () => {
    const parsed = parseMemoryReconciliation({
      ops: [
        {
          op: 'archive',
          memoryId: 'mem_old',
          reason: 'wrong',
          citations: [{ conversationId: 'c2', excerpt: 'actually x' }],
        },
      ],
    });
    expect(parsed.operations[0]!.operation).toMatchObject({
      op: 'archive',
      memoryId: 'mem_old',
      reason: 'wrong',
    });
  });

  it('requires conversation ids on create and archive citations', () => {
    const parsed = parseMemoryReconciliation({
      ops: [
        createOp({ citations: [{ excerpt: 'no conversation named' }] }),
        {
          op: 'archive',
          id: 'mem_old',
          reason: 'wrong',
          citations: [{ excerpt: 'no conversation' }],
        },
      ],
    });
    expect(parsed.operations).toEqual([]);
    expect(parsed.rejected).toEqual([
      { index: 0, reasons: ['citations must name a conversationId'] },
      {
        index: 1,
        reasons: ['citations need a conversationId and an evidenceRef or excerpt'],
      },
    ]);
  });

  it('rejects a duplicate archive without a different duplicateOf', () => {
    const parsed = parseMemoryReconciliation({
      ops: [
        { op: 'archive', id: 'mem_a', reason: 'duplicate' },
        { op: 'archive', id: 'mem_a', reason: 'duplicate', duplicateOf: 'mem_a' },
      ],
    });
    expect(parsed.operations).toEqual([]);
    expect(parsed.rejected.map((entry) => entry.reasons)).toEqual([
      ['duplicate archive requires duplicateOf'],
      ['duplicateOf must name another memory'],
    ]);
  });

  it('rejects unknown ops, invalid reasons and secret-looking creates', () => {
    const parsed = parseMemoryReconciliation({
      ops: [
        { op: 'rewrite', id: 'mem_a' },
        { op: 'archive', id: 'mem_a', reason: 'boring' },
        createOp({ content: 'Deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789' }),
      ],
    });
    expect(parsed.operations).toEqual([]);
    expect(parsed.rejected).toHaveLength(3);
    expect(parsed.rejected[0]!.reasons[0]).toContain('op must be create or archive');
    expect(parsed.rejected[1]!.reasons[0]).toContain('reason must be one of');
    expect(parsed.rejected[2]!.reasons).toContain('content looks like a secret');
  });

  it('enforces per-run operation caps', () => {
    const creates = Array.from({ length: MEMORY_RECONCILIATION_MAX_CREATES + 1 }, (_, index) =>
      createOp({ content: `Distinct workflow statement number ${index} long enough.` }),
    );
    const archives = Array.from({ length: MEMORY_RECONCILIATION_MAX_ARCHIVES + 1 }, (_, index) => ({
      op: 'archive',
      id: `mem_${index}`,
      reason: 'duplicate',
      duplicateOf: 'mem_keep',
    }));
    const parsed = parseMemoryReconciliation({ ops: [...creates, ...archives] });
    expect(parsed.operations).toHaveLength(
      MEMORY_RECONCILIATION_MAX_CREATES + MEMORY_RECONCILIATION_MAX_ARCHIVES,
    );
    expect(parsed.rejected.map((entry) => entry.reasons[0])).toEqual([
      'create operation cap reached',
      'reconciliation operation cap reached',
    ]);
  });

  it('reports a missing ops array', () => {
    expect(parseMemoryReconciliation('not json')).toEqual({
      operations: [],
      rejected: [{ index: -1, reasons: ['response has no reconciliation ops array'] }],
    });
    expect(parseMemoryReconciliation({ ops: 'nope' }).rejected).toEqual([
      { index: -1, reasons: ['response has no reconciliation ops array'] },
    ]);
  });
});
