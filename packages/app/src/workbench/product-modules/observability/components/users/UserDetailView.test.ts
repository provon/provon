import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type { UserSummary } from '$lib/api/observability-read-model';
import UserDetailView from './UserDetailView.svelte';

vi.mock('$app/navigation', () => ({
  replaceState: vi.fn(),
  goto: vi.fn(),
  invalidate: vi.fn(),
  invalidateAll: vi.fn(),
}));

vi.mock('$lib/workspace/state', async () => {
  const { readable } = await import('svelte/store');
  return { activeProject: readable({ slug: 'demo' }) };
});

const { conversationConsoleMock } = vi.hoisted(() => ({
  conversationConsoleMock: vi.fn(),
}));

vi.mock('../conversations/ConversationConsole.svelte', () => ({
  default: (_payload: unknown, props: unknown) => conversationConsoleMock(props),
}));

const user: UserSummary = {
  id: 'user-1',
  displayId: 'Ada Lovelace',
  identified: true,
  user: {
    id: 'user-1',
    email: null,
    full_name: 'Ada Lovelace',
    hash: null,
    name: 'Ada',
    roles: null,
  },
  traceIds: [],
  conversationIds: [],
  spanCount: 42,
  errorSpanCount: 1,
  firstSeen: 1_788_000_000_000,
  lastSeen: 1_788_000_001_500,
  totalCost: 0.125,
  totalTokens: 8_400,
  inputTokens: 6_000,
  outputTokens: 2_400,
  reasoningOutputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  attributeKeys: ['user.id'],
  status: 'error',
  models: ['model-1'],
  traceCount: 12,
  conversationCount: 4,
};

function renderPresentation(presentation: 'page' | 'drawer'): string {
  return render(UserDetailView, {
    props: { projectId: 'project-1', user, presentation, onClose: vi.fn() },
  }).body;
}

describe('user detail presentations', () => {
  it.each(['page', 'drawer'] as const)(
    'renders the shared identity header and delegates sessions on the %s presentation',
    (presentation) => {
      conversationConsoleMock.mockClear();
      const html = renderPresentation(presentation);

      for (const text of ['Ada Lovelace', 'Last seen']) {
        expect(html).toContain(text);
      }
      expect(html).not.toContain('Sessions');
      expect(html).not.toContain('Traces');
      expect(conversationConsoleMock).toHaveBeenCalledTimes(1);
      expect(conversationConsoleMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'project-1',
          source: { kind: 'remote', scope: { kind: 'user', userId: 'user-1' } },
        }),
      );
      for (const removedSummary of ['Error', 'Identified', 'Spans', 'Tokens', 'Cost']) {
        expect(html).not.toContain(removedSummary);
      }
    },
  );

  it('limits presentation differences to heading semantics and drawer navigation', () => {
    const page = renderPresentation('page');
    const drawer = renderPresentation('drawer');

    expect(page).toMatch(/<h1\b[^>]*>[\s\S]*?Ada Lovelace[\s\S]*?<\/h1>/);
    expect(drawer).toMatch(/<h2\b[^>]*>[\s\S]*?Ada Lovelace[\s\S]*?<\/h2>/);
    expect(page).not.toContain('aria-label="Close user detail"');
    expect(page).not.toContain('aria-label="Open user page"');
    expect(drawer).toContain('aria-label="Close user detail"');
    expect(drawer).toContain('aria-label="Open user page"');
    expect(drawer).toContain('href="/projects/demo/users/user-1"');
  });
});
