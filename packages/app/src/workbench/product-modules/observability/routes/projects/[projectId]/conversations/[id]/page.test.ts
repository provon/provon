import { redirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { load } from './page';

vi.mock('@sveltejs/kit', async () => {
  const actual = await vi.importActual<typeof import('@sveltejs/kit')>('@sveltejs/kit');
  return {
    ...actual,
    redirect: vi.fn((status: number, location: string) => {
      throw Object.assign(new Error(), { status, location });
    }),
  };
});

function makeFetch(traces: Array<Record<string, unknown>>) {
  return vi.fn(async () =>
    Response.json({
      traces,
      pagination: { limit: 1, nextCursor: null },
    }),
  ) as unknown as typeof globalThis.fetch;
}

const sampleTrace = {
  trace_id: 'trace-latest',
  root_span_id: 'span-1',
  root_span_name: 'invoke-agent',
  started_at: 2000,
  duration_ms: 100,
  status: 'ok',
  span_count: 5,
  error_span_count: 0,
  total_cost_usd: 0.01,
  total_tokens: 100,
  input_tokens: 50,
  output_tokens: 50,
  reasoning_output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  environments: [],
  types: [],
  models: [],
  providers: [],
  agents: [],
  workflows: [],
  guardrail_hits: {},
  user_id: null,
  user_hash: null,
  conversation_id: 'conv-123',
  input_preview: null,
  output_preview: null,
  first_ingested_at: 1000,
  last_ingested_at: 2000,
  updated_at: 2000,
};

const parent = async () => ({
  projectId: 'project_1',
  projectSlug: 'project-slug',
});

describe('conversation detail redirect route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirects 308 to the latest trace with view=trajectory when traces exist', async () => {
    const fetch = makeFetch([sampleTrace]);

    try {
      await load({
        fetch,
        params: { projectId: 'project-slug', id: 'conv-123' },
        parent,
      } as never);
      expect.fail('expected redirect');
    } catch (err) {
      expect(err).toMatchObject({
        status: 308,
        location: '/projects/project-slug/traces/trace-latest?view=trajectory',
      });
    }

    expect(fetch).toHaveBeenCalledOnce();
    const url = String(fetch.mock.calls[0]?.[0]);
    expect(url).toContain('/v1/projects/project_1/traces');
    expect(url).toContain('limit=1');
    expect(url).toContain('query=conv-123');
    expect(url).toContain('searchType=conversation-id');
  });

  it('renders EmptyState data when the conversation has no traces', async () => {
    const fetch = makeFetch([]);

    const result = await load({
      fetch,
      params: { projectId: 'project-slug', id: 'conv-empty' },
      parent,
    } as never);

    expect(result).toMatchObject({
      projectId: 'project_1',
      projectSlug: 'project-slug',
      conversationId: 'conv-empty',
    });
    expect(redirect).not.toHaveBeenCalled();
  });
});
