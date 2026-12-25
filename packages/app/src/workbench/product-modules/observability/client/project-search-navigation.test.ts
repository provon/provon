import { describe, expect, it } from 'vitest';
import { resolveProjectSearchHref } from './project-search-navigation';

describe('project search navigation', () => {
  it('does not navigate for an empty query', () => {
    expect(resolveProjectSearchHref('project-slug', 'auto', '   ')).toBeNull();
  });

  it('opens a full trace id directly in auto mode', () => {
    expect(
      resolveProjectSearchHref('project-slug', 'auto', '0123456789abcdef0123456789abcdef'),
    ).toBe('/projects/project-slug/sessions/0123456789abcdef0123456789abcdef');
  });

  it('uses an all-fields trace search for ambiguous auto queries', () => {
    expect(resolveProjectSearchHref('project-slug', 'auto', 'conversation-42')).toBe(
      '/projects/project-slug/sessions?q=conversation-42&range=24h',
    );
  });

  it('preserves an explicit search scope', () => {
    expect(resolveProjectSearchHref('project-slug', 'conversation-id', 'conversation-42')).toBe(
      '/projects/project-slug/sessions?q=conversation-42&scope=conversation-id&range=24h',
    );
  });
});
