import { describe, expect, it, vi } from 'vitest';
import { createWebSearchExecutor } from './duckduckgo-web-search.js';

const SEARCH_RESULT_HTML =
  '<div class="result results_links"><a class="result__a" href="https://example.com">Example</a><a class="result__snippet">A result</a></div>';

describe('web_search', () => {
  it('parses search results into structured records', async () => {
    const executor = createWebSearchExecutor({
      fetch: async () => new Response(SEARCH_RESULT_HTML),
      resolveHostname: async () => ['52.142.124.215'],
    });
    const result = await executor({ query: 'demo' }, {} as never);
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      query: 'demo',
      results: [{ title: 'Example', url: 'https://example.com/', snippet: 'A result' }],
    });
  });

  it('rejects search hosts that resolve to private addresses', async () => {
    const fetch = vi.fn(async () => new Response(SEARCH_RESULT_HTML));
    const executor = createWebSearchExecutor({
      fetch,
      resolveHostname: async () => ['127.0.0.1'],
    });

    const result = await executor({ query: 'demo' }, {} as never);

    expect(result).toMatchObject({ isError: true, rpcErrorCode: -32000 });
    expect(JSON.stringify(result.content)).toContain('Private');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects redirects to local network targets', async () => {
    const fetch = vi.fn(async () => Response.redirect('http://127.0.0.1/internal', 302));
    const executor = createWebSearchExecutor({
      fetch,
      resolveHostname: async () => ['52.142.124.215'],
    });

    const result = await executor({ query: 'demo' }, {} as never);

    expect(result).toMatchObject({ isError: true, rpcErrorCode: -32000 });
    expect(JSON.stringify(result.content)).toContain('Private');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects responses larger than the configured byte limit', async () => {
    const executor = createWebSearchExecutor({
      fetch: async () => new Response('12345'),
      resolveHostname: async () => ['52.142.124.215'],
      maxResponseBytes: 4,
    });

    const result = await executor({ query: 'demo' }, {} as never);

    expect(result).toMatchObject({ isError: true, rpcErrorCode: -32000 });
    expect(JSON.stringify(result.content)).toContain('4 byte limit');
  });
});
