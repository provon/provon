import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnv } from '../env.js';
import handler from './entry.js';

const apiMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  getRuntime: vi.fn(),
}));

vi.mock('./composition.js', () => ({
  getApiRuntime: apiMocks.getRuntime,
}));

// The entry re-exports Durable Object classes that import `cloudflare:workers`,
// which exists only under workerd. The unit test only exercises the fetch
// handler, so stub the module.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {},
}));

beforeEach(() => {
  apiMocks.fetch.mockReset();
  apiMocks.fetch.mockResolvedValue(new Response('api'));
  apiMocks.getRuntime.mockReset();
  apiMocks.getRuntime.mockReturnValue({ app: { fetch: apiMocks.fetch } });
});

describe('API Worker entry', () => {
  it('serves every request from the API runtime', async () => {
    const env = {} as ApiEnv;
    const request = new Request('https://api.example/v1/projects/project_1');
    const ctx = createExecutionContext();

    const response = await handler.fetch!(request, env, ctx);

    expect(await response.text()).toBe('api');
    expect(apiMocks.fetch).toHaveBeenCalledWith(request, env, ctx);
  });
});

function createExecutionContext(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
    props: {},
  };
}
