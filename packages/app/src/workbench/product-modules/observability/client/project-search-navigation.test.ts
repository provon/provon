import { describe, expect, it } from 'vitest';
import { resolveProjectSearchFilters } from './project-search-navigation';

describe('project search navigation', () => {
  it('does not open a list for an empty query', () => {
    expect(resolveProjectSearchFilters('auto', '   ')).toBeNull();
  });

  it('searches a full trace id in auto mode', () => {
    expect(resolveProjectSearchFilters('auto', '0123456789abcdef0123456789abcdef')).toMatchObject({
      query: '0123456789abcdef0123456789abcdef',
      searchMode: 'all',
      dateRange: '24h',
    });
  });

  it('uses an all-fields trace search for ambiguous auto queries', () => {
    expect(resolveProjectSearchFilters('auto', 'conversation-42')).toMatchObject({
      query: 'conversation-42',
      searchMode: 'all',
      dateRange: '24h',
    });
  });

  it('preserves an explicit search scope', () => {
    expect(resolveProjectSearchFilters('conversation-id', 'conversation-42')).toMatchObject({
      query: 'conversation-42',
      searchMode: 'conversation-id',
      dateRange: '24h',
    });
  });
});
