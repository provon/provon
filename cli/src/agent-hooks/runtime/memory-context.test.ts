import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchMemoryContext } from './memory-context.js';
import type { ResolvedTraceTarget } from './identity.js';

const target: ResolvedTraceTarget = {
  apiUrl: 'https://api.provon.dev',
  apiKey: 'key',
  projectId: 'proj_1',
} as unknown as ResolvedTraceTarget;

describe('fetchMemoryContext layer contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests the lean recall layer with limit 8 and the query', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ context: 'recall block' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const text = await fetchMemoryContext(target, 'pnpm test', 1000, 'recall');
    expect(text).toBe('recall block');
    const url = String(fetchMock.mock.calls[0]![0]);
    const params = new URL(url).searchParams;
    expect(params.get('layer')).toBe('recall');
    expect(params.get('limit')).toBe('8');
    expect(params.get('q')).toBe('pnpm test');
  });

  it('requests the baseline layer without a count limit so the server budget applies', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ context: 'baseline block' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const text = await fetchMemoryContext(target, undefined, 1000, 'baseline');
    expect(text).toBe('baseline block');
    const params = new URL(String(fetchMock.mock.calls[0]![0])).searchParams;
    expect(params.get('layer')).toBe('baseline');
    expect(params.has('limit')).toBe(false);
    expect(params.has('q')).toBe(false);
  });
});
