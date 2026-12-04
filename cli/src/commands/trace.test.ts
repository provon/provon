import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';

const testAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

function recordRequests(
  requests: Request[],
  respond: (request: Request) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return respond(request);
  };
}

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon trace commands', () => {
  it('lists trace stats for the project', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'traces', 'stats', '--range', '24h'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ totalSpans: 42 })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/project_1/traces/stats');
    expect(Object.fromEntries(url.searchParams)).toEqual({ range: '24h' });
    expect(jsonOutput(chunks)).toMatchObject({
      ok: true,
      data: { totalSpans: 42 },
    });
  });

  it('lists conversations with filters', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'traces',
        'conversations',
        '--search',
        'timeout',
        '--user-id',
        'user-1',
        '--limit',
        '10',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ conversations: [{ id: 'conv-1' }] })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/project_1/conversations');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      search: 'timeout',
      userId: 'user-1',
      limit: '10',
      range: '1h',
    });
  });

  it('lists traces for a conversation', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'traces',
        'conversation-traces',
        'conv-1',
        '--limit',
        '25',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ traces: [{ traceId: 'trace-1' }] })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/project_1/conversations/conv-1/traces');
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '25' });
  });

  it('lists observed users', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'traces', 'users', '--search', 'alice'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ users: [{ id: 'user-1' }] })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe('/v1/projects/project_1/observed-users');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      search: 'alice',
      limit: '20',
      range: '1h',
    });
  });

  it('fetches a single span', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'traces', 'span', 'trace-1', 'span-1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () => Response.json({ spanId: 'span-1' })),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('GET');
    expect(new URL(requests[0]!.url).pathname).toBe(
      '/v1/projects/project_1/traces/trace-1/spans/span-1',
    );
  });

  it('lists project-scoped traces with API key auth', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'traces',
        'list',
        '--limit',
        '5',
        '--query',
        'trace_cli_1',
        '--search-type',
        'trace-id',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({
            traces: [{ trace_id: 'trace_cli_1' }],
            pagination: { limit: 5, nextCursor: null },
          }),
        ),
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]?.url).toBe(
      'https://api.provon.dev/v1/projects/project_1/traces?limit=5&query=trace_cli_1&searchType=trace-id&range=1h',
    );
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_cli');
    expect(jsonOutput<{ data: { traces: unknown } }>(chunks).data.traces).toEqual([
      { trace_id: 'trace_cli_1' },
    ]);
  });

  it('searches traces with explicit search types', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        'traces',
        'search',
        'checkout failed',
        '--search-type',
        'content,operation-name',
        '--range',
        '6h',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({
            traces: [{ trace_id: 'trace_search_1' }],
            pagination: { limit: 20, nextCursor: null },
          }),
        ),
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]?.url).toBe(
      'https://api.provon.dev/v1/traces?limit=20&query=checkout+failed&searchType=content%2Coperation-name&range=6h',
    );
    expect(jsonOutput<{ data: { query: string; traces: unknown } }>(chunks).data).toMatchObject({
      query: 'checkout failed',
      traces: [{ trace_id: 'trace_search_1' }],
    });
  });

  it('gets raw spans for a trace id', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(['--api-key', 'sk_cli', 'traces', 'get', 'trace_cli_1'], {
      env: {},
      authStore: testAuthStore,
      fetch: recordRequests(requests, () =>
        Response.json({
          spans: [{ trace_id: 'trace_cli_1', span_id: 'span_cli_1' }],
          pagination: { limit: 500, nextCursor: null },
        }),
      ),
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(requests[0]?.url).toBe('https://api.provon.dev/v1/traces/trace_cli_1/spans?limit=500');
    expect(jsonOutput<{ data: { spans: unknown } }>(chunks).data.spans).toEqual([
      { trace_id: 'trace_cli_1', span_id: 'span_cli_1' },
    ]);
  });

  it('follows span pagination so traces get returns the complete trace', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(['--api-key', 'sk_cli', 'traces', 'get', 'trace_cli_1'], {
      env: {},
      authStore: testAuthStore,
      fetch: recordRequests(requests, (request) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (!cursor) {
          return Response.json({
            spans: [{ trace_id: 'trace_cli_1', span_id: 'span_cli_1' }],
            pagination: { limit: 500, nextCursor: 'cursor_2' },
          });
        }
        return Response.json({
          spans: [{ trace_id: 'trace_cli_1', span_id: 'span_cli_2' }],
          pagination: { limit: 500, nextCursor: null },
        });
      }),
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(requests.map((request) => new URL(request.url).searchParams.get('cursor'))).toEqual([
      null,
      'cursor_2',
    ]);
    expect(jsonOutput<{ data: { spans: unknown } }>(chunks).data.spans).toEqual([
      { trace_id: 'trace_cli_1', span_id: 'span_cli_1' },
      { trace_id: 'trace_cli_1', span_id: 'span_cli_2' },
    ]);
  });

  it('gets a trace overview for a trace id', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'traces',
        'overview',
        'trace_cli_1',
        '--limit',
        '5',
      ],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({ summary: { traceId: 'trace_cli_1' }, spanSummaries: [] }),
        ),
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]?.url).toBe(
      'https://api.provon.dev/v1/projects/project_1/traces/trace_cli_1?limit=5',
    );
    expect(jsonOutput<{ data: { overview: unknown } }>(chunks).data.overview).toEqual({
      summary: { traceId: 'trace_cli_1' },
      spanSummaries: [],
    });
  });

  it('exports a trace bundle to disk', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-trace-export-'));
    const requests: Request[] = [];
    const chunks: string[] = [];
    try {
      const code = await runCli(
        [
          '--api-key',
          'sk_cli',
          'traces',
          'export',
          'trace_cli_1',
          '--out',
          tempDir,
          '--no-git-context',
        ],
        {
          env: {},
          authStore: testAuthStore,
          fetch: recordRequests(requests, (request) => {
            if (request.url.endsWith('/v1/traces/trace_cli_1/spans?limit=500')) {
              return Response.json({
                spans: [{ trace_id: 'trace_cli_1', span_id: 'span_cli_1' }],
                pagination: { limit: 500, nextCursor: null },
              });
            }
            return Response.json({
              summary: { traceId: 'trace_cli_1', spanCount: 1 },
              spanSummaries: [{ traceId: 'trace_cli_1', spanId: 'span_cli_1' }],
              totalSpanCount: 1,
              hasMoreSpans: false,
            });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests.map((request) => request.url)).toEqual([
        'https://api.provon.dev/v1/traces/trace_cli_1/spans?limit=500',
        'https://api.provon.dev/v1/traces/trace_cli_1?limit=500',
      ]);
      const manifest = JSON.parse(await readFile(join(tempDir, 'manifest.json'), 'utf8')) as {
        traceId: string;
        counts: { spans: number; spanSummaries: number };
      };
      expect(manifest).toMatchObject({
        traceId: 'trace_cli_1',
        counts: { spans: 1, spanSummaries: 1 },
      });
      expect(await readFile(join(tempDir, 'spans.jsonl'), 'utf8')).toContain('span_cli_1');
      expect(await readFile(join(tempDir, 'overview.json'), 'utf8')).toContain('span_cli_1');
      expect(await readFile(join(tempDir, 'git_context.json'), 'utf8')).toContain(
        '"skipped": true',
      );
      expect(jsonOutput<{ data: { output: string } }>(chunks).data.output).toBe(tempDir);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('summarizes a remote trace overview into a compact Agent-readable report', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', 'traces', 'summarize', 'trace_cli_1', '--top', '1'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({
            summary: {
              traceId: 'trace_cli_1',
              rootSpanName: 'checkout',
              durationMs: 120,
              spanCount: 2,
              errorSpanCount: 1,
              totalCostUsd: 0.02,
            },
            spanSummaries: [
              {
                spanId: 'span_ok',
                name: 'model call',
                status: 'OK',
                startMs: 10,
                endMs: 30,
                inputTokens: 10,
                outputTokens: 20,
                providerName: 'openai',
                modelId: 'gpt-test',
                spanType: 'inference',
                totalCostUsd: 0.01,
              },
              {
                spanId: 'span_error',
                name: 'tool call',
                status: 'ERROR',
                startMs: 30,
                endMs: 120,
                providerName: 'tooling',
                spanType: 'execute_tool',
              },
            ],
            totalSpanCount: 2,
          }),
        ),
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests[0]?.url).toBe('https://api.provon.dev/v1/traces/trace_cli_1?limit=200');
    expect(
      jsonOutput<{ data: { summary: Record<string, unknown> } }>(chunks).data.summary,
    ).toMatchObject({
      traceId: 'trace_cli_1',
      status: 'ERROR',
      summary: {
        rootSpanName: 'checkout',
        spanCount: 2,
        errorSpanCount: 1,
        totalCostUsd: 0.02,
      },
      bottlenecks: [{ spanId: 'span_error', durationMs: 90 }],
      errors: { count: 1, spans: [{ spanId: 'span_error' }] },
      tokens: { inputTokens: 10, outputTokens: 20 },
      providers: ['openai', 'tooling'],
      models: ['gpt-test'],
      spanTypes: ['inference', 'execute_tool'],
    });
  });
});
