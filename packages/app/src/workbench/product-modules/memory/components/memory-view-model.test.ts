import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  filterMemories,
  formatConfidence,
  memoryHeadline,
  memoryPreview,
  summarizeMemories,
} from './memory-view-model';

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: 'mmem_1',
    projectId: 'proj_1',
    ruleId: 'mmrl_1',
    kind: 'project_convention',
    content: 'Use pnpm with frozen lockfiles in CI.',
    topics: ['pnpm', 'ci'],
    confidence: 0.91,
    fingerprint: 'fp',
    citations: [],
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    ...overrides,
  };
}

describe('memory view model', () => {
  it('formats confidence as a bounded percentage', () => {
    expect(formatConfidence(0.91)).toBe('91%');
    expect(formatConfidence(1.4)).toBe('100%');
    expect(formatConfidence(-0.2)).toBe('0%');
  });

  it('uses title as headline and collapses whitespace in preview', () => {
    expect(memoryHeadline(memory({ title: 'Package manager' }))).toBe('Package manager');
    expect(memoryHeadline(memory())).toContain('pnpm');
    const preview = memoryPreview(memory({ content: 'a b c d e' }), 4);
    expect(preview).toBe('a b…');
  });

  it('filters by kind and free text across title/content/topics', () => {
    const rows = [
      memory(),
      memory({
        id: 'mmem_2',
        kind: 'user_preference',
        title: 'Tone',
        content: 'Prefer concise replies.',
        topics: ['tone'],
      }),
      memory({
        id: 'mmem_3',
        kind: 'workflow',
        content: 'Deploy via release branch.',
        topics: ['release'],
      }),
    ];
    expect(filterMemories(rows, { query: '', kind: 'all' })).toHaveLength(3);
    expect(filterMemories(rows, { query: 'pnpm', kind: 'all' })).toHaveLength(1);
    expect(filterMemories(rows, { query: 'tone', kind: 'all' })).toHaveLength(1);
    expect(filterMemories(rows, { query: '', kind: 'workflow' })).toHaveLength(1);
    expect(filterMemories(rows, { query: 'pnpm', kind: 'workflow' })).toHaveLength(0);
  });

  it('summarizes total and kinds', () => {
    const summary = summarizeMemories([
      memory(),
      memory({ id: '2', kind: 'workflow' }),
      memory({ id: '3', kind: 'workflow' }),
    ]);
    expect(summary).toMatchObject({ total: 3 });
    expect(summary.byKind.workflow).toBe(2);
    expect(summary.byKind.project_convention).toBe(1);
  });
});
