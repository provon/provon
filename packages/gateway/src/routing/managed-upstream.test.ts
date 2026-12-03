import { describe, expect, it } from 'vitest';
import { createManagedProviderProject } from './managed-project.js';
import {
  createManagedProviderRoutingResolver,
  createManagedProviderUpstreamResolver,
} from './managed-upstream.js';
import {
  managedProjectCredentials,
  managedProjectSnapshot,
} from './__fixtures__/managed-model-targets.js';
import type { GatewayUpstream } from './types.js';

const caller = {
  organizationId: 'tenant-org',
  projectId: 'tenant-project',
  actor: { type: 'system' as const },
};
const body = '{"model":"provon/deepseek-flash","messages":[{"role":"user","content":"hi"}]}';

function project() {
  return createManagedProviderProject({
    snapshot: managedProjectSnapshot(),
    credentials: managedProjectCredentials,
  });
}

function routingInput(raw: string) {
  return {
    requestContext: caller,
    reference: { raw, model: raw, order: 0 },
    request: new Request('https://gateway.test/v1/chat/completions', { method: 'POST' }),
    requestBodyText: body,
    requirements: { endpoint: 'chat-completions' as const, features: [], model: raw },
    path: '/chat/completions',
  };
}

function upstreamInput(route: { provider: string; targetId?: string }, requestBody = body) {
  return {
    requestContext: caller,
    provider: route.provider,
    ...(route.targetId ? { targetId: route.targetId } : {}),
    path: '/chat/completions',
    request: new Request('https://gateway.test/v1/chat/completions', { method: 'POST' }),
    requestBodyText: requestBody,
    requirements: {
      endpoint: 'chat-completions' as const,
      features: [],
      model: 'provon/deepseek-flash',
    },
  };
}

describe('createManagedProviderRoutingResolver', () => {
  it('expands the managed alias into its primary + fallback vendor chain for any caller', async () => {
    const routes = await createManagedProviderRoutingResolver(project())(
      routingInput('provon/deepseek-flash'),
    );
    // Routes carry the public alias as their logical model so snapshot bindings
    // match even when request parsing separates `provon/` from the model name.
    expect(routes).toEqual([
      {
        provider: 'deepseek',
        targetId: 'deepseek-official',
        gatewayModelId: 'provon/deepseek-flash',
      },
      { provider: 'cloudflare', targetId: 'cf-ai', gatewayModelId: 'provon/deepseek-flash' },
    ]);
  });

  it('does not interpret provon/auto as Auto Router or resolve bare auto from the managed pool', () => {
    const snapshot = managedProjectSnapshot();
    snapshot.config.autoRouter = { enabled: true };
    const resolver = createManagedProviderRoutingResolver(
      createManagedProviderProject({ snapshot, credentials: managedProjectCredentials }),
    );
    expect(resolver(routingInput('provon/auto'))).toEqual([]);
    expect(resolver(routingInput('auto'))).toBeNull();
  });

  it('leaves non-managed references to ordinary routing', async () => {
    expect(
      await createManagedProviderRoutingResolver(project())(routingInput('deepseek/deepseek-chat')),
    ).toBeNull();
  });
});

describe('createManagedProviderUpstreamResolver', () => {
  it('resolves a route to the vendor target with the operator credential', async () => {
    const resolved = (await createManagedProviderUpstreamResolver(project())(
      upstreamInput({ provider: 'cloudflare', targetId: 'cf-ai' }),
    )) as GatewayUpstream[];
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      provider: 'cloudflare',
      targetId: 'cf-ai',
      apiKey: 'cf-token',
      authType: 'byok',
      modelBinding: { upstreamModelId: '@cf/deepseek-ai/deepseek-flash' },
    });
  });

  it('ignores requests that do not name an managed model', async () => {
    expect(
      await createManagedProviderUpstreamResolver(project())(
        upstreamInput({ provider: 'deepseek' }, '{"model":"deepseek-chat"}'),
      ),
    ).toBeNull();
  });
});
