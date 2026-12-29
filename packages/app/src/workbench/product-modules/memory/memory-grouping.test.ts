import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  applyMemoryConsole,
  countByStatus,
  parseStatusTab,
  statusCountBaseRows,
  statusUrlValue,
  type MemoryConsoleState,
} from './memory-grouping';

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

function state(overrides: Partial<MemoryConsoleState> = {}): MemoryConsoleState {
  return {
    query: '',
    status: 'active',
    ...overrides,
  };
}

describe('memory status grouping', () => {
  const rows = [
    memory({ id: '1' }),
    memory({
      id: '2',
      status: 'archived',
      content: 'Deploy on Friday.',
    }),
    memory({
      id: '3',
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

  it('keeps status counts contextual to the query', () => {
    const base = statusCountBaseRows(rows, state({ query: 'deploy' }));
    expect(countByStatus(base)).toEqual({ active: 0, archived: 1 });
  });

  it('matches query terms against content and topics', () => {
    const byContent = applyMemoryConsole(rows, state({ query: 'frozen' }));
    expect(byContent.map((r) => r.id)).toEqual(['1']);
    const byTopic = applyMemoryConsole(rows, state({ query: 'ci' }));
    expect(byTopic.map((r) => r.id)).toEqual(['1']);
  });

  it('parses and serializes the status URL contract', () => {
    expect(parseStatusTab(new URLSearchParams())).toBe('active');
    expect(parseStatusTab(new URLSearchParams('status=archived'))).toBe('archived');
    expect(parseStatusTab(new URLSearchParams('status=bogus'))).toBe('active');
    expect(statusUrlValue('active')).toBeNull();
    expect(statusUrlValue('archived')).toBe('archived');
  });
});
