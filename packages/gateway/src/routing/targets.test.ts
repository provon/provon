import { describe, expect, it, vi } from 'vitest';
import { createGatewaySnapshotUpstreamResolver } from './targets.js';
import type { GatewayProjectRuntimeSnapshot } from './types.js';
const context = { organizationId: 'org', projectId: 'project', actor: { type: 'system' as const } };
function snapshot(): GatewayProjectRuntimeSnapshot {
  return {
    organizationId: context.organizationId,
    enabled: true,
    config: { providers: [] },
    observability: {},
    plugins: [],
    usagePolicies: [],
    updatedAt: 1,
    targets: [
      {
        id: 'target',
        provider: 'deepseek',
        driverId: 'deepseek',
        providerKind: 'preset',
        displayName: 'DeepSeek',
        enabled: true,
        authType: 'byok',
        baseUrl: null,
        endpointConfig: {
          mode: 'exact-url',
          endpointUrls: { 'chat-completions': 'https://api.deepseek.com/chat/completions' },
        },
        authScheme: { kind: 'bearer' },
        priority: 0,
        timeoutMs: null,
        retryPolicy: null,
        fallbackPolicy: null,
        circuitBreakerPolicy: null,
        headerOverrides: {},
        updatedAt: 1,
        credentials: [
          { id: 'key', secret: 'KEY_BINDING', enabled: true, priority: 0, updatedAt: 1 },
        ],
        modelBindings: [
          {
            id: 'binding',
            gatewayModelId: 'model',
            normalizedGatewayModelId: 'model',
            upstreamModelId: 'deepseek-chat',
            normalizedUpstreamModelId: 'deepseek-chat',
            endpointTypes: ['chat-completions'],
            features: ['streaming'],
            enabled: true,
            source: 'manual',
            contextWindow: 4096,
            maxOutputTokens: 512,
          },
        ],
      },
    ],
  };
}
function input(project = snapshot(), body = '{"model":"model","stream":true}') {
  return {
    requestContext: context,
    provider: 'deepseek',
    path: '/chat/completions',
    request: new Request('https://gateway.test'),
    requestBodyText: body,
    runtimeSnapshot: project,
  };
}
describe('snapshot upstream resolver', () => {
  it('injects credential resolution and carries model caps to the attempt', async () => {
    const resolveCredential = vi.fn(() => ({ apiKey: 'key' }));
    const result = await createGatewaySnapshotUpstreamResolver({ resolveCredential })(input());
    expect(result).toMatchObject([
      {
        apiKey: 'key',
        modelBinding: {
          upstreamModelId: 'deepseek-chat',
          contextWindow: 4096,
          maxOutputTokens: 512,
        },
      },
    ]);
    expect(resolveCredential.mock.calls[0]).toBeDefined();
  });
  it('does not load secrets for disabled or incompatible bindings', async () => {
    const resolveCredential = vi.fn(() => ({ apiKey: 'key' }));
    const project = snapshot();
    project.targets[0]!.modelBindings[0]!.enabled = false;
    expect(
      await createGatewaySnapshotUpstreamResolver({ resolveCredential })(input(project)),
    ).toEqual([]);
    expect(resolveCredential).not.toHaveBeenCalled();
  });
  it('matches a provider-prefixed binding when the model reference has no prefix', async () => {
    const project = snapshot();
    const binding = project.targets[0]!.modelBindings[0]!;
    binding.gatewayModelId = 'deepseek/decision-model';
    binding.normalizedGatewayModelId = 'deepseek/decision-model';
    binding.upstreamModelId = 'decision-model';
    binding.normalizedUpstreamModelId = 'decision-model';
    binding.endpointTypes = ['decisions'];
    project.targets[0]!.endpointConfig = {
      mode: 'exact-url',
      endpointUrls: { decisions: 'https://api.deepseek.com/v1/systemone' },
    };
    const result = await createGatewaySnapshotUpstreamResolver({
      resolveCredential: () => ({ apiKey: 'key' }),
    })({
      ...input(project, '{"model":"deepseek/decision-model"}'),
      path: '/decisions',
      requirements: { endpoint: 'decisions', model: 'decision-model', features: [] },
    });
    expect(result).toMatchObject([{ modelBinding: { gatewayModelId: 'deepseek/decision-model' } }]);
  });
  it('keeps round-robin ordering through final attempt sorting', async () => {
    const project = snapshot();
    project.targets[0]!.credentials.push({
      id: 'key-two',
      secret: 'SECOND',
      enabled: true,
      priority: 0,
      updatedAt: 1,
    });
    const resolver = createGatewaySnapshotUpstreamResolver({
      resolveCredential: ({ credential }) => ({ apiKey: credential.secret }),
    });
    const first = (await resolver(input(project))) as import('./types.js').GatewayUpstream[];
    const second = (await resolver(input(project))) as import('./types.js').GatewayUpstream[];
    expect(first[0]!.credential!.id).not.toEqual(second[0]!.credential!.id);
    expect(second[0]!.routingPriority).toBeLessThan(second[1]!.routingPriority!);
  });
  it('does not let caller context select a different organization snapshot', async () => {
    const resolveCredential = vi.fn(() => ({ apiKey: 'key' }));
    const project = snapshot();
    project.organizationId = 'another-org';
    expect(
      await createGatewaySnapshotUpstreamResolver({ resolveCredential })(input(project)),
    ).toBeNull();
    expect(resolveCredential).not.toHaveBeenCalled();
  });
});
