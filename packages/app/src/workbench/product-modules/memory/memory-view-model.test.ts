import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import { memoryHeadline, memoryPreview } from './memory-view-model';

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: 'mmem_1',
    projectId: 'proj_1',
    status: 'active',
    content: 'Use pnpm with frozen lockfiles in CI.',
    topics: ['pnpm', 'ci'],
    fingerprint: 'fp',
    citations: [],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe('memory view model', () => {
  it('uses the statement as headline and collapses whitespace in preview', () => {
    expect(memoryHeadline(memory())).toBe('Use pnpm with frozen lockfiles in CI.');
    const preview = memoryPreview(memory({ content: 'a b c d e' }), 4);
    expect(preview).toBe('a b…');
  });
});
