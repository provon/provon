import { describe, expect, it } from 'vitest';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import { buildDecisionModelRows } from './decision-models-view';

describe('buildDecisionModelRows', () => {
  it('merges a catalog decision model with its key binding', () => {
    const rows = buildDecisionModelRows({
      provider: providerOption({
        value: 'liquid',
        models: [
          {
            id: 'liquid/d1.2',
            label: 'd1.2',
            category: 'decision',
            description: 'Default decision model.',
          },
        ],
      }),
      keys: [
        providerKey({
          provider: 'liquid',
          bindings: [{ gatewayModelId: 'd1.2', upstreamModelId: 'd1.2' }],
        }),
      ],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      gatewayModelId: 'liquid/d1.2',
      upstreamModelId: 'd1.2',
      label: 'd1.2',
      description: 'Default decision model.',
      keyName: 'liquid key',
      status: 'ready',
    });
  });

  it('lists custom decision bindings even when the catalog has no models', () => {
    const rows = buildDecisionModelRows({
      provider: providerOption({ value: 'my-decisions', models: [] }),
      keys: [
        providerKey({
          provider: 'my-decisions',
          displayName: 'My decisions',
          bindings: [{ gatewayModelId: 'my-decisions/router', upstreamModelId: 'router' }],
        }),
      ],
    });

    expect(rows).toEqual([
      expect.objectContaining({
        gatewayModelId: 'my-decisions/router',
        upstreamModelId: 'router',
        keyName: 'My decisions',
        status: 'ready',
      }),
    ]);
  });

  it('reports catalog models as needing a key before a connection exists', () => {
    const rows = buildDecisionModelRows({
      provider: providerOption({
        value: 'typesafe',
        models: [{ id: 'typesafe/jev-latest', label: 'Jev 1.14', category: 'decision' }],
      }),
      keys: [],
    });

    expect(rows).toEqual([
      expect.objectContaining({ gatewayModelId: 'typesafe/jev-latest', status: 'needs-key' }),
    ]);
  });

  it('marks rows served by a disabled key as disabled', () => {
    const rows = buildDecisionModelRows({
      provider: providerOption({ value: 'my-decisions', models: [] }),
      keys: [
        providerKey({
          provider: 'my-decisions',
          enabled: false,
          bindings: [{ gatewayModelId: 'my-decisions/router', upstreamModelId: 'router' }],
        }),
      ],
    });

    expect(rows[0]?.status).toBe('disabled');
  });
});

function providerOption(
  input: Partial<GatewayProviderOption> & Pick<GatewayProviderOption, 'value'>,
): GatewayProviderOption {
  return {
    label: input.value,
    iconHref: `/icons/${input.value}.svg`,
    exampleModel: 'example-model',
    models: [],
    baseUrlPlaceholder: 'Default endpoint',
    ...input,
  };
}

function providerKey(input: {
  provider: string;
  displayName?: string;
  enabled?: boolean;
  bindings: ReadonlyArray<{ gatewayModelId: string; upstreamModelId: string }>;
}): GatewayProviderKeyManagementRecord {
  const keyId = `key_${input.provider}`;
  return {
    id: keyId,
    organizationId: 'org_1',
    projectId: 'project_1',
    provider: input.provider,
    displayName: input.displayName ?? `${input.provider} key`,
    enabled: input.enabled ?? true,
    baseUrl: null,
    authType: 'byok',
    priority: 0,
    timeoutMs: null,
    fallbackPolicy: null,
    retryPolicy: null,
    circuitBreakerPolicy: null,
    headerOverrides: {},
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    credentials: [
      {
        id: `credential_${input.provider}`,
        organizationId: 'org_1',
        projectId: 'project_1',
        keyId,
        label: null,
        enabled: true,
        priority: 0,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null,
        hasSecret: true,
        maskedSecret: 'sk-test...WUTS',
      },
    ],
    modelBindings: input.bindings.map((binding, index) => ({
      id: `binding_${input.provider}_${index}`,
      organizationId: 'org_1',
      projectId: 'project_1',
      keyId,
      gatewayModelId: binding.gatewayModelId,
      normalizedGatewayModelId: binding.gatewayModelId.toLowerCase(),
      upstreamModelId: binding.upstreamModelId,
      normalizedUpstreamModelId: binding.upstreamModelId.toLowerCase(),
      endpointTypes: [],
      features: [],
      metadata: {},
      source: 'manual',
      enabled: true,
      contextWindow: null,
      maxOutputTokens: null,
      pricingProfileId: null,
      lastSyncedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })),
  };
}
