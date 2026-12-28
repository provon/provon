import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchMemoryContext } from './memory-context.js';
import type { ResolvedTraceTarget } from './identity.js';

const target: ResolvedTraceTarget = {
  apiUrl: 'https://api.provon.dev',
  apiKey: 'key',
  projectId: 'proj_1',
} as unknown as ResolvedTraceTarget;

describe('fetchMemoryContext', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests the single project memory context endpoint without query filters', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ context: 'baseline block' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const text = await fetchMemoryContext(target, 1000);
    expect(text).toBe('baseline block');
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/v1/projects/proj_1/memories/context');
    expect([...url.searchParams.keys()]).toEqual([]);
  });

  it('returns null on error responses and missing context', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ context: null }), { status: 200 })),
    );
    expect(await fetchMemoryContext(target, 1000)).toBeNull();
  });
});
