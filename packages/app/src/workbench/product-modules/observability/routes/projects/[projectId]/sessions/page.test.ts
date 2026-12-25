import { describe, expect, it, vi } from 'vitest';
import { load } from './page';

describe('sessions page loader', () => {
  it('hydrates URL filters, the first conversation page, and statistics together', async () => {
    const stats = { totalTraces: 0 };
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const url = String(request);
      if (url.includes('/traces/stats')) return Response.json(stats);
      if (url.includes('/conversations')) {
        return Response.json({ conversations: [], pagination: { limit: 20, nextCursor: null } });
      }
      return Response.json({ traces: [], pagination: { limit: 20, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL(
      'https://app.example.test/projects/project-1/sessions?q=failed&scope=output&range=7d',
    );

    const result = await load({
      fetch,
      parent: async () => ({
        projectId: 'project_1',
        project: { activatedAt: 1 },
      }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result).toMatchObject({
      initialQuery: 'failed',
      initialSearchMode: 'output',
      initialDateRange: '7d',
      initialConversationSummaries: [],
      initialConversationPagination: { limit: 20, nextCursor: null },
      initialConversationError: null,
      initialTraceStats: stats,
      initialTraceStatsError: null,
      scrollMode: 'contained',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const calls = fetchMock.mock.calls.map(([request]) => String(request));
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.stringContaining('/conversations'),
        expect.stringContaining('/traces/stats'),
      ]),
    );
    const conversationsRequest = calls.find((call) => call.includes('/conversations'))!;
    expect(conversationsRequest).toContain('search=failed');
    expect(conversationsRequest).toContain('searchType=output');
    expect(conversationsRequest).toContain('limit=20');
    const statsRequest = calls.find((call) => call.includes('/traces/stats'))!;
    expect(statsRequest).toContain('query=failed');
    expect(statsRequest).toContain('searchType=output');
    const ranges = fetchMock.mock.calls.map(([request]) =>
      new URL(String(request), url.origin).searchParams.get('range'),
    );
    expect(new Set(ranges).size).toBe(1);
    const [start, end] = ranges[0]!.split('-').map(Number);
    expect(end! - start!).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('maps the selected issue and conversation facets onto both requests', async () => {
    const fetchMock = vi.fn(async () => Response.json({ conversations: [] }));
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL(
      'https://app.example.test/projects/project-1/sessions?issue=errors&status=error&model=gpt-4o',
    );

    await load({
      fetch,
      parent: async () => ({
        projectId: 'project_1',
        project: { activatedAt: 1 },
      }),
      url,
      depends: vi.fn(),
    } as never);

    const calls = fetchMock.mock.calls.map(([request]) => String(request));
    const conversationsRequest = calls.find((call) => call.includes('/conversations'))!;
    expect(conversationsRequest).toContain('issue=errors');
    expect(conversationsRequest).toContain('filter=');
    const statsRequest = calls.find((call) => call.includes('/traces/stats'))!;
    expect(statsRequest).toContain('issue=errors');
    expect(statsRequest).toContain('level=error');
    expect(statsRequest).toContain('filter=');
  });

  it('does not query telemetry before a project is activated', async () => {
    const fetchMock = vi.fn();
    const fetch = fetchMock as unknown as typeof globalThis.fetch;

    const result = await load({
      fetch,
      parent: async () => ({
        projectId: 'project_1',
        project: { activatedAt: null },
      }),
      url: new URL('https://app.example.test/projects/project-1/sessions'),
      depends: vi.fn(),
    } as never);

    expect(result).toMatchObject({
      initialConversationSummaries: [],
      initialConversationPagination: null,
      initialConversationError: null,
      initialTraceStats: null,
      initialTraceStatsError: null,
      scrollMode: 'contained',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
