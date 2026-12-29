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

function renderDetail(extra: Record<string, unknown> = {}): string {
  return render(UserDetailView, {
    props: { projectId: 'project-1', user, onClose: vi.fn(), ...extra },
  }).body;
}

describe('user detail drawer view', () => {
  it('renders the shared identity header and delegates the user conversation list', () => {
    conversationConsoleMock.mockClear();
    const html = renderDetail();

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
  });

  it('supports back and close navigation without a standalone user page link', () => {
    const html = renderDetail({ onBack: vi.fn() });

    expect(html).toContain('aria-label="Close user detail"');
    expect(html).toContain('aria-label="Back"');
    expect(html).not.toContain('aria-label="Open user page"');
    expect(html).not.toContain('href="/projects/demo/users/user-1"');
  });
});
