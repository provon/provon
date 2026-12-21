import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from '$lib/api/memories';
import {
  applyMemoryConsole,
  confidenceFacetRows,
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
    ruleId: 'mmrl_1',
    kind: 'project_convention',
    status: 'active',
    content: 'Use pnpm with frozen lockfiles in CI.',
    title: null,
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

function state(overrides: Partial<MemoryConsoleState> = {}): MemoryConsoleState {
  return {
    query: '',
    status: 'active',
    confidence: [],
    kind: [],
    ...overrides,
  };
}

describe('memory status grouping', () => {
  const rows = [
    memory({ id: '1', confidence: 0.95 }),
    memory({
      id: '2',
      kind: 'workflow',
      status: 'invalid',
      confidence: 0.7,
      content: 'Deploy on Friday.',
    }),
    memory({
      id: '3',
      kind: 'user_preference',
      status: 'invalid',
      confidence: 0.4,
      content: 'Prefer terse answers.',
    }),
  ];

  it('counts active and invalid rows', () => {
    expect(countByStatus(rows)).toEqual({ active: 1, invalid: 2 });
  });

  it('defaults to the active tab and filters invalid rows out', () => {
    const active = applyMemoryConsole(rows, state());
    expect(active.map((r) => r.id)).toEqual(['1']);
    const invalid = applyMemoryConsole(rows, state({ status: 'invalid' }));
    expect(invalid.map((r) => r.id)).toEqual(['2', '3']);
  });

  it('keeps status counts contextual to query and rail facets', () => {
    const base = statusCountBaseRows(rows, state({ query: 'deploy' }));
    expect(countByStatus(base)).toEqual({ active: 0, invalid: 1 });

    const byKind = statusCountBaseRows(rows, state({ kind: ['user_preference'] }));
    expect(countByStatus(byKind)).toEqual({ active: 0, invalid: 1 });
  });

  it('applies confidence and kind facets on top of the status tab', () => {
    const result = applyMemoryConsole(rows, state({ status: 'invalid', confidence: ['low'] }));
    expect(result.map((r) => r.id)).toEqual(['3']);

    const kindResult = applyMemoryConsole(rows, state({ status: 'invalid', kind: ['workflow'] }));
    expect(kindResult.map((r) => r.id)).toEqual(['2']);
  });

  it('computes confidence facet counts within query+kind+status scope', () => {
    const counted = confidenceFacetRows(rows, state({ status: 'invalid' }));
    expect(counted.map((r) => r.id).sort()).toEqual(['2', '3']);
  });

  it('computes kind facet counts within query+confidence+status scope', () => {
    const counted = kindFacetRows(rows, state({ status: 'active' }));
    expect(counted.map((r) => r.id)).toEqual(['1']);
  });

  it('parses and serializes the status URL contract', () => {
    expect(parseStatusTab(new URLSearchParams())).toBe('active');
    expect(parseStatusTab(new URLSearchParams('status=invalid'))).toBe('invalid');
    expect(parseStatusTab(new URLSearchParams('status=bogus'))).toBe('active');
    expect(statusUrlValue('active')).toBeNull();
    expect(statusUrlValue('invalid')).toBe('invalid');
  });
});
