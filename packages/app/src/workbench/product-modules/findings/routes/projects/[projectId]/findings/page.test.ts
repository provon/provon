import { describe, expect, it, vi } from 'vitest';
import { load } from './page';

describe('findings page loader', () => {
  it('hydrates server-filtered findings, counts, controls, and volume statistics', async () => {
    const stats = {
      start_ms: 0,
      end_ms: 1,
      bucket_ms: 3_600_000,
      buckets: [{ bucketStartMs: 0, findingCount: 2, highSeverityCount: 1 }],
    };
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const url = String(request);
      if (url.includes('/findings/stats')) return Response.json(stats);
      if (url.includes('/findings/counts')) {
        return Response.json({
          byQueue: { all: 2, active: 2, resolved: 0, ignored: 0 },
          bySeverity: { high: 2 },
          byCategoryFamily: { runtime: 2 },
        });
      }
      if (url.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL('https://app.example.test/projects/project-1/findings?range=7d');

    const result = await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result).toMatchObject({
      initialDateRange: '7d',
      findings: [],
      findingsError: null,
      initialFindingStats: stats,
      initialFindingStatsError: null,
    });
    expect(result).toMatchObject({
      initialQueue: 'active',
      initialFindingFilterCounts: { byQueue: { active: 2 } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const requestUrls = fetchMock.mock.calls.map(
      ([request]) => new URL(String(request), url.origin),
    );
    const statsRequest = requestUrls.find((requestUrl) =>
      requestUrl.pathname.endsWith('/findings/stats'),
    );
    expect(statsRequest?.searchParams.get('range')).toBe('7d');
    expect(statsRequest?.searchParams.get('queue')).toBe('active');

    // The findings list shares the selected time window (resolved to absolute
    // last-seen bounds so cursor pagination uses the same bounds).
    const listRequest = requestUrls.find(
      (requestUrl) =>
        requestUrl.pathname.endsWith('/findings') &&
        !requestUrl.pathname.endsWith('/findings/stats') &&
        !requestUrl.pathname.endsWith('/findings/counts'),
    );
    const lastSeenAfter = Number(listRequest?.searchParams.get('lastSeenAfter'));
    const lastSeenBefore = Number(listRequest?.searchParams.get('lastSeenBefore'));
    expect(Number.isFinite(lastSeenAfter)).toBe(true);
    expect(Number.isFinite(lastSeenBefore)).toBe(true);
    expect(lastSeenBefore - lastSeenAfter).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000);
    expect(lastSeenBefore - lastSeenAfter).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 60_000);
    expect(listRequest?.searchParams.get('queue')).toBe('active');

    const countsRequest = requestUrls.find((requestUrl) =>
      requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(countsRequest?.searchParams.get('queue')).toBe('active');
  });

  it('resolves a narrow relative range onto the findings list request', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const value = String(request);
      if (value.includes('/findings/stats'))
        return Response.json({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] });
      if (value.includes('/findings/counts'))
        return Response.json({
          byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
          bySeverity: {},
          byCategoryFamily: {},
        });
      if (value.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL('https://app.example.test/projects/project-1/findings?range=15m');

    await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    const listRequest = fetchMock.mock.calls
      .map(([request]) => new URL(String(request), url.origin))
      .find(
        (requestUrl) =>
          requestUrl.pathname.endsWith('/findings') &&
          !requestUrl.pathname.endsWith('/findings/stats') &&
          !requestUrl.pathname.endsWith('/findings/counts'),
      );
    const windowMs =
      Number(listRequest?.searchParams.get('lastSeenBefore')) -
      Number(listRequest?.searchParams.get('lastSeenAfter'));
    expect(windowMs).toBeGreaterThan(15 * 60 * 1000 - 5_000);
    expect(windowMs).toBeLessThan(15 * 60 * 1000 + 5_000);
  });

  it('preserves the all queue and public search parameter', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const value = String(request);
      if (value.includes('/findings/stats')) {
        return Response.json({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] });
      }
      if (value.includes('/findings/counts')) {
        return Response.json({
          byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
          bySeverity: {},
          byCategoryFamily: {},
        });
      }
      if (value.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL(
      'https://app.example.test/projects/project-1/findings?queue=all&search=timeout',
    );

    const result = await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result.initialQueue).toBe('all');
    expect(result.initialSearchText).toBe('timeout');
    const requestUrls = fetchMock.mock.calls.map(
      ([request]) => new URL(String(request), url.origin),
    );
    const listRequest = requestUrls.find(
      (requestUrl) =>
        requestUrl.pathname.endsWith('/findings') &&
        !requestUrl.pathname.endsWith('/findings/stats') &&
        !requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(listRequest?.searchParams.has('queue')).toBe(false);
    expect(listRequest?.searchParams.get('search')).toBe('timeout');
    const countsRequest = requestUrls.find((requestUrl) =>
      requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(countsRequest?.searchParams.has('queue')).toBe(false);
  });

  it('keeps only known trackers from the URL and sends them to every findings request', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const value = String(request);
      if (value.includes('/findings/stats'))
        return Response.json({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] });
      if (value.includes('/findings/counts'))
        return Response.json({
          byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
          bySeverity: {},
          byStage: {},
          byTracker: {},
        });
      if (value.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const url = new URL(
      'https://app.example.test/projects/project-1/findings?tracker=github,asana,none',
    );

    const result = await load({
      fetch: fetchMock as unknown as typeof globalThis.fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result.initialTrackers).toEqual(['github', 'none']);
    const findingRequests = fetchMock.mock.calls
      .map(([request]) => new URL(String(request), url.origin))
      .filter((requestUrl) => requestUrl.pathname.includes('/diagnostics/findings'));
    expect(findingRequests).toHaveLength(3);
    for (const requestUrl of findingRequests) {
      expect(requestUrl.searchParams.get('tracker')).toBe('github,none');
    }
  });

  it('surfaces a statistics error without dropping the findings page', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const url = String(request);
      if (url.includes('/findings/stats')) {
        return Response.json({ error: 'unavailable' }, { status: 500 });
      }
      if (url.includes('/findings/counts'))
        return Response.json({
          byQueue: { all: 1, active: 1, resolved: 0, ignored: 0 },
          bySeverity: { high: 1 },
          byCategoryFamily: {},
        });
      if (url.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({
        findings: [{ id: 'fnd-1' }],
        pagination: { limit: 50, nextCursor: null },
      });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;

    const result = await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url: new URL('https://app.example.test/projects/project-1/findings'),
      depends: vi.fn(),
    } as never);

    expect(result.findings).toHaveLength(1);
    expect(result.initialFindingStats).toBeNull();
    expect(result.initialFindingStatsError).toBeTruthy();
  });

  it('passes a valid minConfidence through to the findings list request', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const value = String(request);
      if (value.includes('/findings/stats'))
        return Response.json({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] });
      if (value.includes('/findings/counts'))
        return Response.json({
          byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
          bySeverity: {},
          byCategoryFamily: {},
        });
      if (value.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL('https://app.example.test/projects/project-1/findings?minConfidence=0.7');

    const result = await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result.initialMinConfidence).toBe(0.7);
    const requestUrls = fetchMock.mock.calls.map(
      ([request]) => new URL(String(request), url.origin),
    );
    const listRequest = requestUrls.find(
      (requestUrl) =>
        requestUrl.pathname.endsWith('/findings') &&
        !requestUrl.pathname.endsWith('/findings/stats') &&
        !requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(listRequest?.searchParams.get('minConfidence')).toBe('0.7');
    const countsRequest = requestUrls.find((requestUrl) =>
      requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(countsRequest?.searchParams.get('minConfidence')).toBe('0.7');
  });

  it('ignores invalid minConfidence values', async () => {
    const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
      const value = String(request);
      if (value.includes('/findings/stats'))
        return Response.json({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] });
      if (value.includes('/findings/counts'))
        return Response.json({
          byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
          bySeverity: {},
          byCategoryFamily: {},
        });
      if (value.includes('/diagnostics/rules')) return Response.json({ rules: [] });
      return Response.json({ findings: [], pagination: { limit: 50, nextCursor: null } });
    });
    const fetch = fetchMock as unknown as typeof globalThis.fetch;
    const url = new URL('https://app.example.test/projects/project-1/findings?minConfidence=0.42');

    const result = await load({
      fetch,
      parent: async () => ({ projectId: 'project_1', projectSlug: 'project-1' }),
      url,
      depends: vi.fn(),
    } as never);

    expect(result.initialMinConfidence).toBeNull();
    const requestUrls = fetchMock.mock.calls.map(
      ([request]) => new URL(String(request), url.origin),
    );
    const listRequest = requestUrls.find(
      (requestUrl) =>
        requestUrl.pathname.endsWith('/findings') &&
        !requestUrl.pathname.endsWith('/findings/stats') &&
        !requestUrl.pathname.endsWith('/findings/counts'),
    );
    expect(listRequest?.searchParams.has('minConfidence')).toBe(false);
  });
});
