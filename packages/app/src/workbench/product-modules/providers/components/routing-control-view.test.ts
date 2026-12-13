import { describe, expect, it } from 'vitest';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import {
  buildRoutingTargetOptions,
  gatewayModelIdMatches,
  routingTargetCapability,
  routingTargetCapabilityLabel,
} from './routing-control-view';

function key(input: {
  id: string;
  provider: string;
  enabled?: boolean;
  displayName?: string;
  credentials?: Array<{ enabled: boolean }>;
  bindings?: Array<{
    gatewayModelId: string;
    enabled: boolean;
    endpointTypes?: string[];
  }>;
}): GatewayProviderKeyManagementRecord {
  return {
    id: input.id,
    provider: input.provider,
    enabled: input.enabled ?? true,
    displayName: input.displayName ?? input.id,
    credentials: (input.credentials ?? [{ enabled: true }]) as never,
    modelBindings: (input.bindings ?? []).map((binding, index) => ({
      id: `${input.id}-binding-${index}`,
      gatewayModelId: binding.gatewayModelId,
      upstreamModelId: binding.gatewayModelId,
      enabled: binding.enabled,
      endpointTypes: binding.endpointTypes ?? [],
    })) as never,
  } as unknown as GatewayProviderKeyManagementRecord;
}

describe('routingTargetCapability', () => {
  it('classifies endpoint families from binding endpoint types', () => {
    expect(routingTargetCapability(['decisions'])).toBe('decision');
    expect(routingTargetCapability(['chat-completions'])).toBe('chat');
    expect(routingTargetCapability(['chat-completions', 'responses'])).toBe('chat');
    expect(routingTargetCapability(['chat-completions', 'decisions'])).toBe('both');
  });

  it('treats empty endpoint types as unrestricted', () => {
    expect(routingTargetCapability([])).toBe('any');
  });

  it('labels capabilities for the toolbar', () => {
    expect(routingTargetCapabilityLabel('decision')).toBe('Decision');
    expect(routingTargetCapabilityLabel('chat')).toBe('Chat');
    expect(routingTargetCapabilityLabel('both')).toBe('Chat · Decision');
    expect(routingTargetCapabilityLabel('any')).toBe('Any endpoint');
  });
});

describe('buildRoutingTargetOptions', () => {
  const providerLabels = new Map([
    ['liquid', 'Liquid AI'],
    ['openai', 'OpenAI'],
  ]);

  it('builds one key target per enabled key with its aggregated capability', () => {
    const keys = [
      key({
        id: 'k1',
        provider: 'liquid',
        displayName: 'Liquid key',
        bindings: [{ gatewayModelId: 'liquid/d1.2', enabled: true, endpointTypes: ['decisions'] }],
      }),
    ];

    const options = buildRoutingTargetOptions({ keys, providerLabels });
    const keyTarget = options.find((option) => option.value === 'target:k1');
    expect(keyTarget).toMatchObject({
      provider: 'liquid',
      targetId: 'k1',
      label: 'Liquid key',
      capability: 'decision',
      gatewayModelIds: ['liquid/d1.2'],
      ready: true,
    });
  });

  it('aggregates chat and decision bindings into a both capability', () => {
    const keys = [
      key({
        id: 'k1',
        provider: 'openai',
        bindings: [
          { gatewayModelId: 'openai/gpt-6', enabled: true, endpointTypes: ['chat-completions'] },
          { gatewayModelId: 'openai/jev', enabled: true, endpointTypes: ['decisions'] },
        ],
      }),
    ];

    const options = buildRoutingTargetOptions({ keys, providerLabels });
    expect(options.find((option) => option.value === 'target:k1')?.capability).toBe('both');
  });

  it('ignores disabled keys and disabled bindings', () => {
    const keys = [
      key({
        id: 'off',
        provider: 'liquid',
        enabled: false,
        bindings: [{ gatewayModelId: 'liquid/d1.2', enabled: true, endpointTypes: ['decisions'] }],
      }),
      key({
        id: 'on',
        provider: 'liquid',
        bindings: [{ gatewayModelId: 'liquid/d1.2', enabled: false, endpointTypes: ['decisions'] }],
      }),
    ];

    const options = buildRoutingTargetOptions({ keys, providerLabels });
    expect(options).toHaveLength(2); // key target + provider default, both with no models
    const keyTarget = options.find((option) => option.value === 'target:on');
    expect(keyTarget?.gatewayModelIds).toEqual([]);
    expect(keyTarget?.capability).toBe('any');
  });

  it('adds a provider-default target aggregating every enabled key binding', () => {
    const keys = [
      key({
        id: 'k1',
        provider: 'liquid',
        bindings: [{ gatewayModelId: 'liquid/d1.2', enabled: true, endpointTypes: ['decisions'] }],
      }),
      key({
        id: 'k2',
        provider: 'liquid',
        bindings: [
          { gatewayModelId: 'liquid/d1.2-ultra', enabled: true, endpointTypes: ['decisions'] },
        ],
      }),
    ];

    const options = buildRoutingTargetOptions({ keys, providerLabels });
    const providerTarget = options.find((option) => option.value === 'provider:liquid');
    expect(providerTarget).toMatchObject({
      label: 'Liquid AI default',
      capability: 'decision',
      ready: true,
    });
    expect(providerTarget?.gatewayModelIds).toEqual(['liquid/d1.2', 'liquid/d1.2-ultra']);
  });

  it('reports not-ready keys when no credential is enabled', () => {
    const keys = [key({ id: 'k1', provider: 'liquid', credentials: [{ enabled: false }] })];
    const options = buildRoutingTargetOptions({ keys, providerLabels });
    expect(options.find((option) => option.value === 'target:k1')?.ready).toBe(false);
  });
});

describe('gatewayModelIdMatches', () => {
  it('matches the full id and the provider-prefix suffix', () => {
    expect(gatewayModelIdMatches('liquid/d1.2', 'liquid/d1.2')).toBe(true);
    expect(gatewayModelIdMatches('d1.2', 'liquid/d1.2')).toBe(true);
    expect(gatewayModelIdMatches('liquid/d1.2', 'LIQUID/D1.2')).toBe(true);
    expect(gatewayModelIdMatches('liquid/glide', 'liquid/d1.2')).toBe(false);
  });
});
