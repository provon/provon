import { describe, expect, it } from 'vitest';
import { ApiClient } from '$lib/api/client';
import { loadUserDetail } from './user-detail';

describe('observed user detail', () => {
  it('loads an exact user without adding a dashboard time range', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response(JSON.stringify(observedUserSummary('codex-local')), { status: 200 });
    }) as typeof fetch;
    const client = new ApiClient({
      fetch: fetchImpl,
      projectId: 'project_1',
      baseUrl: '/v1',
    });

    const detail = await loadUserDetail(client, 'user:codex-local');

    expect(calls).toEqual(['/v1/projects/project_1/observed-users/codex-local']);
    expect(detail.user).toMatchObject({ id: 'codex-local', displayId: 'codex-local' });
  });

  it('returns a missing detail as null', async () => {
    const client = new ApiClient({
      fetch: (async () =>
        new Response(JSON.stringify({ error: 'user not found' }), { status: 404 })) as typeof fetch,
      projectId: 'project_1',
      baseUrl: '/v1',
    });

    await expect(loadUserDetail(client, 'missing')).resolves.toEqual({ user: null });
  });
});

function observedUserSummary(userId: string) {
  return {
    user_id: userId,
    user_hash: null,
    first_seen_at: 100,
    last_seen_at: 200,
    trace_count: 1,
    conversation_count: 1,
    span_count: 2,
    error_span_count: 0,
    status: 'OK',
    environments: ['development'],
    models: ['test-model'],
    input_tokens: 10,
    output_tokens: 5,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: 15,
    total_cost_usd: 0,
    first_ingested_at: 100,
    last_ingested_at: 200,
    updated_at: 200,
  };
}
