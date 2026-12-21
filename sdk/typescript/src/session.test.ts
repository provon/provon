import { describe, expect, it, vi } from 'vitest';
import { computeActionHash, GuardSession, InMemoryGuardSessionStore, Provon } from './index.js';
import type { GuardSessionStore } from './index.js';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

async function allowResponse(overrides: Record<string, unknown> = {}) {
  const toolCall = { kind: 'shell', name: 'Bash', arguments: { command: 'ls' } };
  return {
    evaluationId: 'rev_1',
    status: 'completed',
    cursor: 'cur_next',
    decision: 'allow',
    mode: 'enforce',
    callId: 'call_1',
    actionHash: await computeActionHash(toolCall),
    matched: false,
    wouldBlock: false,
    wouldAsk: false,
    decisionSource: 'none',
    assessment: null,
    rule: null,
    reason: null,
    failure: null,
    durationMs: 12,
    ...overrides,
  };
}

function bodyAt(fetchMock: ReturnType<typeof vi.fn>, index: number): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls[index]![1]?.body)) as Record<string, unknown>;
}

describe('GuardSession', () => {
  it('persists cursor, delivered ids and root instructions across calls', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValueOnce(jsonResponse(await allowResponse()));
    fetchMock.mockResolvedValueOnce(jsonResponse(await allowResponse({ cursor: 'cur_2' })));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const session = new GuardSession(client, {
      conversationId: 'conv_1',
      source: 'codex',
      runtime: { sandboxMode: 'workspace-write' },
    });

    await session.evaluateToolCall({
      name: 'Bash',
      arguments: { command: 'ls' },
      delta: [
        { id: 'r1', role: 'user', content: 'List files.' },
        { id: 'a1', role: 'assistant', content: 'Checking.' },
      ],
    });
    await session.evaluateToolCall({
      name: 'Bash',
      arguments: { command: 'ls' },
      delta: [
        { id: 'r1', role: 'user', content: 'List files.' },
        { id: 'a1', role: 'assistant', content: 'Checking.' },
        { id: 'a2', role: 'assistant', content: 'Done.' },
      ],
    });

    const first = bodyAt(fetchMock, 0);
    const second = bodyAt(fetchMock, 1);
    expect(first).toMatchObject({
      conversationId: 'conv_1',
      source: 'codex',
      runtime: { sandboxMode: 'workspace-write' },
      retainedUserInstructions: [],
      delta: [
        { id: 'r1', kind: 'user', source: 'root_user', text: 'List files.' },
        { id: 'a1', kind: 'assistant', text: 'Checking.' },
      ],
    });
    expect(first).not.toHaveProperty('cursor');
    expect(second.cursor).toBe('cur_next');
    // Already delivered entries are filtered; the root instruction is re-attested.
    expect(second.delta).toEqual([{ id: 'a2', kind: 'assistant', text: 'Done.' }]);
    expect(second.retainedUserInstructions).toEqual(['List files.']);
  });

  it('generates stable entry ids when the caller omits them', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    fetchMock.mockResolvedValueOnce(jsonResponse(await allowResponse()));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const session = new GuardSession(client, { conversationId: 'conv_ids' });

    const input = {
      name: 'Bash',
      delta: [{ role: 'user' as const, content: 'List files.' }],
    };
    await expect(session.evaluateToolCall(input)).rejects.toMatchObject({ code: 'network_error' });
    await session.evaluateToolCall(input);

    const first = bodyAt(fetchMock, 0).delta as Array<{ id: string }>;
    const second = bodyAt(fetchMock, 1).delta as Array<{ id: string }>;
    expect(first[0]!.id).toBe('sdk:0');
    expect(second[0]!.id).toBe(first[0]!.id);
  });

  it('clears a rejected cursor, keeps delivered ids, and retries once', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'INVALID_GUARD_REQUEST',
            message: 'cursor does not match conversationId',
            details: { field: 'cursor' },
          },
        },
        { status: 400 },
      ),
    );
    fetchMock.mockResolvedValueOnce(jsonResponse(await allowResponse({ cursor: 'fresh' })));
    const store = new InMemoryGuardSessionStore();
    store.save('conv_cursor', {
      cursor: 'stale',
      deliveredIds: ['old'],
      rootInstructions: [],
      nextSequence: 3,
      compacted: false,
    });
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const session = new GuardSession(client, { conversationId: 'conv_cursor', store });

    await session.evaluateToolCall({
      name: 'Bash',
      delta: [{ id: 'new', role: 'user', content: 'Hi' }],
    });

    expect(bodyAt(fetchMock, 0).cursor).toBe('stale');
    expect(bodyAt(fetchMock, 1)).not.toHaveProperty('cursor');
    expect(store.load('conv_cursor')).toMatchObject({
      cursor: 'fresh',
      deliveredIds: ['old', 'new'],
    });
  });

  it('keeps compaction sticky and supports shared stores', async () => {
    const store: GuardSessionStore = new InMemoryGuardSessionStore();
    const firstFetch = vi.fn<typeof fetch>();
    firstFetch.mockResolvedValueOnce(jsonResponse(await allowResponse()));
    await new GuardSession(new Provon({ apiKey: 'key', fetch: firstFetch }), {
      conversationId: 'conv_compact',
      store,
    }).evaluateToolCall({
      name: 'Bash',
      isCompacted: true,
      delta: [{ id: 'a', role: 'assistant', content: 'Summary.' }],
    });

    const secondFetch = vi.fn<typeof fetch>();
    secondFetch.mockResolvedValueOnce(jsonResponse(await allowResponse()));
    await new GuardSession(new Provon({ apiKey: 'key', fetch: secondFetch }), {
      conversationId: 'conv_compact',
      store,
    }).evaluateToolCall({ name: 'Bash', delta: [] });

    expect(bodyAt(secondFetch, 0).isCompacted).toBe(true);
    expect(bodyAt(secondFetch, 0).delta).toEqual([]);
  });

  it('serializes concurrent calls on the same session', async () => {
    const body = await allowResponse();
    const fetchMock = vi.fn<typeof fetch>();
    let releaseFirst!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    fetchMock.mockImplementationOnce(() => {
      markStarted();
      return new Promise<Response>((resolve) => {
        releaseFirst = () => resolve(jsonResponse(body));
      });
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(body));
    const client = new Provon({ apiKey: 'key', fetch: fetchMock });
    const session = new GuardSession(client, { conversationId: 'conv_queue' });

    const first = session.evaluateToolCall({
      name: 'Bash',
      delta: [{ role: 'user', content: 'Hi' }],
    });
    const second = session.evaluateToolCall({ name: 'Bash' });
    await started;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyAt(fetchMock, 0).cursor).toBeUndefined();
    expect(bodyAt(fetchMock, 1).cursor).toBe('cur_next');
  });

  it('enforces the session result with the configured ask and fail policies', async () => {
    const store = new InMemoryGuardSessionStore();
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        await allowResponse({
          decision: 'ask',
          reason: 'Needs confirmation.',
        }),
      ),
    );
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const open = new GuardSession(new Provon({ apiKey: 'key', fetch: fetchMock }), {
      conversationId: 'conv_enforce',
      store,
    });

    const asked = await open.enforceToolCall({
      name: 'Bash',
      kind: 'shell',
      arguments: { command: 'ls' },
      delta: [{ id: 'r1', role: 'user', content: 'List files.' }],
    });
    expect(asked).toMatchObject({ decision: 'deny', failed: false, reason: 'Needs confirmation.' });

    const failedOpen = await open.enforceToolCall({
      name: 'Bash',
      kind: 'shell',
      arguments: { command: 'ls' },
    });
    expect(failedOpen).toMatchObject({ decision: 'allow', failed: true });

    const closedFetch = vi.fn<typeof fetch>();
    closedFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    const closed = new GuardSession(
      new Provon({ apiKey: 'key', failMode: 'closed', fetch: closedFetch }),
      { conversationId: 'conv_closed', store },
    );
    const failedClosed = await closed.enforceToolCall({ name: 'Bash' });
    expect(failedClosed).toMatchObject({ decision: 'deny', failed: true });
  });
});
