import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  applyMemoryConsole,
  countByStatus,
  kindFacetRows,
  parseStatusTab,
  statusCountBaseRows,
  statusUrlValue,
  type MemoryConsoleState,
} from './memory-grouping';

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

function state(overrides: Partial<MemoryConsoleState> = {}): MemoryConsoleState {
  return {
    query: '',
    status: 'active',
    kind: [],
    ...overrides,
  };
}

describe('memory status grouping', () => {
  const rows = [
    memory({ id: '1' }),
    memory({
      id: '2',
      kind: 'workflow',
      status: 'archived',
      content: 'Deploy on Friday.',
    }),
    memory({
      id: '3',
      kind: 'user_preference',
      status: 'archived',
      content: 'Prefer terse answers.',
    }),
  ];

  it('counts active and archived rows', () => {
    expect(countByStatus(rows)).toEqual({ active: 1, archived: 2 });
  });

  it('defaults to the active tab and filters archived rows out', () => {
    const active = applyMemoryConsole(rows, state());
    expect(active.map((r) => r.id)).toEqual(['1']);
    const archived = applyMemoryConsole(rows, state({ status: 'archived' }));
    expect(archived.map((r) => r.id)).toEqual(['2', '3']);
  });

  it('keeps status counts contextual to query and rail facets', () => {
    const base = statusCountBaseRows(rows, state({ query: 'deploy' }));
    expect(countByStatus(base)).toEqual({ active: 0, archived: 1 });

    const byKind = statusCountBaseRows(rows, state({ kind: ['user_preference'] }));
    expect(countByStatus(byKind)).toEqual({ active: 0, archived: 1 });
  });

  it('applies the kind facet on top of the status tab', () => {
    const kindResult = applyMemoryConsole(rows, state({ status: 'archived', kind: ['workflow'] }));
    expect(kindResult.map((r) => r.id)).toEqual(['2']);
  });

  it('computes kind facet counts within query+status scope', () => {
    const counted = kindFacetRows(rows, state({ status: 'archived' }));
    expect(counted.map((r) => r.id).sort()).toEqual(['2', '3']);
  });

  it('parses and serializes the status URL contract', () => {
    expect(parseStatusTab(new URLSearchParams())).toBe('active');
    expect(parseStatusTab(new URLSearchParams('status=archived'))).toBe('archived');
    expect(parseStatusTab(new URLSearchParams('status=bogus'))).toBe('active');
    expect(statusUrlValue('active')).toBeNull();
    expect(statusUrlValue('archived')).toBe('archived');
  });
});
