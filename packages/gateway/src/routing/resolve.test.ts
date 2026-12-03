import { describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@provon/auth/request-context';
import { resolveGatewayRequest, type GatewayRoutingResolver } from './resolve.js';
import { parseGatewayRequest } from '../request/parse.js';
import { createDeploymentProviderRegistry } from '../providers/registry.js';
import type { GatewayUpstreamResolver } from './types.js';
const requestContext: RequestContext = {
  organizationId: 'org_1',
  projectId: 'proj_1',
  actor: {
    type: 'api_key',
    apiKeyId: 'key_1',
    apiKeyCapabilities: ['gateway:invoke'],
    apiKeyScope: { type: 'project', orgId: 'org_1', projectId: 'proj_1' },
    accessState: 'active',
  },
};

function request(body: string): Request {
  return new Request('https://gateway.test/v1/chat/completions', {
    method: 'POST',
    body,
  });
}

describe('resolveGatewayRequest routing resolver', () => {
  it('does not apply project routing to explicit provider model references', async () => {
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => ['anthropic']);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      apiKey: 'sk-test',
      authType: 'byok',
    }));
    const requestBodyText = JSON.stringify({ model: 'openai/gpt-4o' });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
    });

    expect(routingResolver).not.toHaveBeenCalled();
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.provider).toBe('openai');
    expect(result.attempts[0]?.gatewayModel).toBe('gpt-4o');
    expect(result.attempts[0]?.upstreamModel).toBe('gpt-4o');
    expect(result.attempts[0]?.requestedModel).toBe('openai/gpt-4o');
  });

  it('routes an explicit managed provider reference through the deployment routing tree', async () => {
    const providerRegistry = createDeploymentProviderRegistry({
      managedModels: ['provon/deepseek-flash'],
    });
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => [
      {
        provider: 'deepseek',
        targetId: 'official-deepseek-target',
        gatewayModelId: 'deepseek-chat',
      },
    ]);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider, targetId }) => ({
      provider,
      targetId,
      apiKey: 'sk-managed',
      authType: 'byok',
    }));
    const requestBodyText = JSON.stringify({
      model: 'provon/deepseek-flash',
      messages: [{ role: 'user', content: 'route managed model' }],
    });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
      providerRegistry,
    });

    expect(routingResolver).toHaveBeenCalledOnce();
    expect(upstreamResolver).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'deepseek',
        targetId: 'official-deepseek-target',
        requirements: expect.objectContaining({ model: 'deepseek-chat' }),
      }),
    );
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatchObject({
      provider: 'deepseek',
      requestedModel: 'provon/deepseek-flash',
      gatewayModel: 'deepseek-chat',
      upstreamModel: 'deepseek-chat',
    });
  });

  it('does not route an explicit non-managed provider reference even when a managed provider exists', async () => {
    const providerRegistry = createDeploymentProviderRegistry({
      managedModels: ['provon/deepseek-flash'],
    });
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => ['anthropic']);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      apiKey: 'sk-byok',
      authType: 'byok',
    }));
    const requestBodyText = JSON.stringify({ model: 'openai/gpt-4o' });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
      providerRegistry,
    });

    expect(routingResolver).not.toHaveBeenCalled();
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.provider).toBe('openai');
    expect(result.attempts[0]?.requestedModel).toBe('openai/gpt-4o');
  });

  it('applies project routing to plain model references', async () => {
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => ['anthropic', 'openai']);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      apiKey: 'sk-test',
      authType: 'byok',
    }));
    const requestBodyText = JSON.stringify({ model: 'gpt-4o' });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
    });

    expect(routingResolver).toHaveBeenCalledOnce();
    expect(result.attempts.map((attempt) => attempt.provider)).toEqual(['anthropic', 'openai']);
    expect(result.attempts.map((attempt) => attempt.gatewayModel)).toEqual(['gpt-4o', 'gpt-4o']);
    expect(result.attempts.map((attempt) => attempt.upstreamModel)).toEqual(['gpt-4o', 'gpt-4o']);
  });

  it('assigns attempt indexes in execution order after priority sorting', async () => {
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => ['anthropic', 'openai']);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      apiKey: 'sk-test',
      authType: 'byok',
      routingPriority: provider === 'anthropic' ? 2000 : 0,
    }));
    const requestBodyText = JSON.stringify({ model: 'gpt-4o' });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
    });

    // Construction order follows the routing resolver (anthropic first), but the
    // cheaper-priority upstream executes first.
    expect(result.attempts.map((attempt) => attempt.provider)).toEqual(['openai', 'anthropic']);
    expect(result.attempts.map((attempt) => attempt.index)).toEqual([0, 1]);
  });

  it('allows routed targets to replace the upstream model', async () => {
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => [
      {
        provider: 'anthropic',
        targetId: 'target_anthropic',
        gatewayModelId: 'claude-3-5-sonnet-latest',
      },
    ]);
    const upstreamModels: Array<string | null | undefined> = [];
    const upstreamTargets: Array<string | undefined> = [];
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(
      ({ provider, targetId, requirements }) => {
        upstreamModels.push(requirements?.model);
        upstreamTargets.push(targetId);
        return {
          provider,
          apiKey: 'sk-test',
          authType: 'byok',
        };
      },
    );
    const requestBodyText = JSON.stringify({ model: 'example/claude-3-5-sonnet', messages: [] });

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
    });

    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.provider).toBe('anthropic');
    expect(result.attempts[0]?.gatewayModel).toBe('claude-3-5-sonnet-latest');
    expect(result.attempts[0]?.upstreamModel).toBe('claude-3-5-sonnet-latest');
    expect(result.attempts[0]?.requestedModel).toBe('example/claude-3-5-sonnet');
    expect(upstreamModels).toEqual(['claude-3-5-sonnet-latest']);
    expect(upstreamTargets).toEqual(['target_anthropic']);
  });

  it('passes parsed capability requirements through routing and upstream resolvers', async () => {
    const requestBodyText = JSON.stringify({
      model: 'gpt-4o',
      messages: [],
      tools: [{ type: 'function', function: { name: 'lookup' } }],
    });
    const parsedRequest = parseGatewayRequest({
      bodyText: requestBodyText,
      path: '/v1/chat/completions',
      requestUrl: 'https://gateway.test/v1/chat/completions',
    });
    const routingResolver = vi.fn<GatewayRoutingResolver>(() => ['openai']);
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      apiKey: 'sk-test',
      authType: 'byok',
    }));

    await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      routingResolver,
      parsedRequest,
    });

    expect(routingResolver).toHaveBeenCalledWith(
      expect.objectContaining({
        requirements: expect.objectContaining({
          model: 'gpt-4o',
          features: expect.arrayContaining(['tool-calling']),
        }),
      }),
    );
    expect(upstreamResolver).toHaveBeenCalledWith(
      expect.objectContaining({
        requirements: expect.objectContaining({
          model: 'gpt-4o',
          features: expect.arrayContaining(['tool-calling']),
        }),
      }),
    );
  });

  it('resolves a project-defined provider namespace with a static driver upstream', async () => {
    const requestBodyText = JSON.stringify({
      model: 'internal-kimi/kimi-2.7-code',
      messages: [],
    });
    const parsedRequest = parseGatewayRequest({
      bodyText: requestBodyText,
      path: '/v1/chat/completions',
      knownProviderIds: ['internal-kimi'],
    });
    const upstreamResolver = vi.fn<GatewayUpstreamResolver>(({ provider }) => ({
      provider,
      driverId: 'openai-compatible',
      apiKey: 'sk-test',
      authType: 'byok',
    }));

    const result = await resolveGatewayRequest({
      requestContext,
      request: request(requestBodyText),
      requestBodyText,
      path: '/v1/chat/completions',
      upstreamResolver,
      parsedRequest,
    });

    expect(result.attempts[0]).toMatchObject({
      provider: 'internal-kimi',
      requestedModel: 'internal-kimi/kimi-2.7-code',
      upstreamModel: 'kimi-2.7-code',
    });
  });
});
