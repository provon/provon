import { describe, expect, it } from 'vitest';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { findModelBindingTargets } from './model-row-bindings';

function key(
  partial: Partial<GatewayProviderKeyManagementRecord>,
): GatewayProviderKeyManagementRecord {
  return {
    id: 'key-1',
    organizationId: 'org',
    projectId: 'proj',
    provider: 'openai',
    driverId: 'openai',
    providerKind: 'preset',
    displayName: 'Primary',
    enabled: true,
    baseUrl: null,
    authType: 'byok',
    priority: 0,
    credentials: [],
    modelBindings: [],
    ...partial,
  } as GatewayProviderKeyManagementRecord;
}

const option: GatewayModelOption = {
  value: 'openai/gpt-6.2-sol',
  provider: 'openai',
  providerLabel: 'OpenAI',
  model: 'gpt-6.2-sol',
  modelLabel: 'GPT-6.2 Sol',
  iconHref: '',
  available: true,
};

describe('findModelBindingTargets', () => {
  it('matches a binding by normalized provider/model identity', () => {
    const keys = [
      key({
        id: 'k1',
        displayName: 'Primary',
        modelBindings: [
          {
            id: 'b1',
            keyId: 'k1',
            gatewayModelId: 'gpt-6.2-sol',
            upstreamModelId: 'gpt-6.2-sol',
            endpointTypes: ['chat-completions'],
            features: [],
            enabled: true,
            source: 'manual',
          },
        ],
      }),
    ];

    const targets = findModelBindingTargets(keys, option);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ keyId: 'k1', bindingId: 'b1', keyName: 'Primary' });
  });

  it('keeps bindings across multiple keys for the same model', () => {
    const keys = [
      key({
        id: 'k1',
        modelBindings: [
          {
            id: 'b1',
            gatewayModelId: 'gpt-6.2-sol',
            endpointTypes: [],
            features: [],
            enabled: true,
          },
        ],
      }),
      key({
        id: 'k2',
        displayName: 'Backup',
        modelBindings: [
          {
            id: 'b2',
            gatewayModelId: 'openai/gpt-6.2-sol',
            endpointTypes: [],
            features: [],
            enabled: true,
          },
        ],
      }),
    ];

    expect(findModelBindingTargets(keys, option)).toHaveLength(2);
  });

  it('matches namespaced decision ids and excludes other providers', () => {
    const decision: GatewayModelOption = {
      ...option,
      value: 'liquid/d1.2',
      provider: 'liquid',
      model: 'liquid/d1.2',
    };
    const keys = [
      key({
        provider: 'liquid',
        driverId: 'liquid',
        modelBindings: [
          {
            id: 'bd',
            gatewayModelId: 'liquid/d1.2',
            endpointTypes: ['decisions'],
            features: [],
            enabled: true,
          },
        ],
      }),
      key({
        provider: 'openai',
        modelBindings: [
          {
            id: 'bo',
            gatewayModelId: 'gpt-6.2-sol',
            endpointTypes: [],
            features: [],
            enabled: true,
          },
        ],
      }),
    ];

    const targets = findModelBindingTargets(keys, decision);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.bindingId).toBe('bd');
  });

  it('returns no targets for catalog/All-mode or auto options', () => {
    expect(findModelBindingTargets([], option)).toEqual([]);
  });
});
