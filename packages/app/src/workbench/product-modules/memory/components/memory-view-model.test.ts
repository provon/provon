import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  memoryHeadline,
  memoryKindBadgeVariant,
  memoryKindLabel,
  memoryPreview,
} from './memory-view-model';

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: 'mmem_1',
    projectId: 'proj_1',
    kind: 'project_convention',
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
  it('labels kinds and picks a badge variant', () => {
    expect(memoryKindLabel('workflow')).toBe('Workflow');
    expect(memoryKindBadgeVariant('workflow')).toBe('success');
    expect(memoryKindBadgeVariant('project_convention')).toBe('default');
  });

  it('uses title as headline and collapses whitespace in preview', () => {
    expect(memoryHeadline(memory({ title: 'Package manager' }))).toBe('Package manager');
    expect(memoryHeadline(memory())).toContain('pnpm');
    const preview = memoryPreview(memory({ content: 'a b c d e' }), 4);
    expect(preview).toBe('a b…');
  });
});
