import { describe, expect, it, vi } from 'vitest';
import { load } from './page';

describe('traces page loader', () => {
  it('hydrates URL filters, the first trace page, and statistics together', async () => {
    const stats = { totalTraces: 0 };
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const url = String(request);
      return Response.json(
        url.includes('/traces/stats')
          ? stats
          : { traces: [], pagination: { limit: 20, nextCursor: null } },
      );
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL(
      'https://app.example.test/projects/project-1/traces?q=failed&scope=output&range=7d',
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
      initialTraceSummaries: [],
      initialTracePagination: { limit: 20, nextCursor: null },
      initialTraceError: null,
      initialTraceStats: stats,
      initialTraceStatsError: null,
      scrollMode: 'contained',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([request]) => String(request))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('query=failed'),
        expect.stringContaining('searchType=output'),
      ]),
    );
    const ranges = fetchMock.mock.calls.map(([request]) =>
      new URL(String(request), url.origin).searchParams.get('range'),
    );
    expect(new Set(ranges).size).toBe(1);
    const [start, end] = ranges[0]!.split('-').map(Number);
    expect(end! - start!).toBe(7 * 24 * 60 * 60 * 1000);
    const listRequest = fetchMock.mock.calls.find(
      ([request]) => !String(request).includes('/stats'),
    )!;
    expect(new URL(String(listRequest[0]), url.origin).searchParams.get('limit')).toBe('20');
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
      url: new URL('https://app.example.test/projects/project-1/traces'),
      depends: vi.fn(),
    } as never);

    expect(result).toMatchObject({
      initialTraceSummaries: [],
      initialTracePagination: null,
      initialTraceError: null,
      initialTraceStats: null,
      initialTraceStatsError: null,
      scrollMode: 'contained',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
