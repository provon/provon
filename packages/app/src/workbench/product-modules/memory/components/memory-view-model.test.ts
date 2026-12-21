import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  confidenceBucket,
  filterMemoryConsole,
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
    status: 'active',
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

  it('buckets confidence at the 0.6 and 0.8 boundaries', () => {
    expect(confidenceBucket(0.95)).toBe('high');
    expect(confidenceBucket(0.8)).toBe('high');
    expect(confidenceBucket(0.79)).toBe('medium');
    expect(confidenceBucket(0.6)).toBe('medium');
    expect(confidenceBucket(0.59)).toBe('low');
  });

  it('filters the console by query, locked kind tab and confidence facet', () => {
    const rows = [
      memory({ id: '1', confidence: 0.95 }),
      memory({ id: '2', kind: 'workflow', confidence: 0.7, content: 'Deploy on Friday.' }),
      memory({
        id: '3',
        kind: 'user_preference',
        confidence: 0.4,
        content: 'Prefer terse answers.',
      }),
    ];
    expect(filterMemoryConsole(rows, { query: '', kind: 'all', confidence: [] })).toHaveLength(3);
    expect(
      filterMemoryConsole(rows, { query: '', kind: 'all', confidence: ['high'] }).map((r) => r.id),
    ).toEqual(['1']);
    expect(
      filterMemoryConsole(rows, { query: '', kind: 'all', confidence: ['medium', 'low'] }),
    ).toHaveLength(2);
    expect(
      filterMemoryConsole(rows, { query: '', kind: 'workflow', confidence: ['high'] }),
    ).toHaveLength(0);
    expect(
      filterMemoryConsole(rows, { query: 'deploy', kind: 'all', confidence: [] }).map((r) => r.id),
    ).toEqual(['2']);
  });
});
