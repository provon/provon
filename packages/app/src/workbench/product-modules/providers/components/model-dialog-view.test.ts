import { describe, expect, it } from 'vitest';
import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { ModelPrice } from '@provon/model-pricing/types';
import {
  buildCreateKeyDrafts,
  buildEditKeyDrafts,
  EMPTY_PRICE_DRAFT,
  parseModelPriceDraft,
  priceDraftFromModel,
  resolveBindingWrites,
  routingKeyGroups,
} from './model-dialog-view';
import type { ModelBindingTarget } from './model-row-bindings';

function key(
  partial: Partial<GatewayProviderKeyManagementRecord> = {},
): GatewayProviderKeyManagementRecord {
  return {
    id: 'key-1',
    organizationId: 'org',
    projectId: 'proj',
    provider: 'openai',
    driverId: 'openai',
    providerKind: 'preset',
    displayName: 'Primary pool',
    enabled: true,
    baseUrl: null,
    authType: 'byok',
    priority: 0,
    credentials: [{ id: 'cred-1', hasSecret: true, enabled: true }],
    modelBindings: [],
    ...partial,
  } as GatewayProviderKeyManagementRecord;
}

function binding(partial: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    keyId: 'key-1',
    gatewayModelId: 'gpt-5-mini',
    upstreamModelId: null,
    endpointTypes: ['chat-completions'],
    features: [],
    enabled: true,
    source: 'manual',
    ...partial,
  };
}

const target: ModelBindingTarget = {
  keyId: 'k1',
  keyName: 'Primary pool',
  bindingId: 'b1',
  gatewayModelId: 'gpt-5-mini',
  upstreamModelId: 'gpt-5-mini-upstream',
  endpointTypes: ['chat-completions', 'responses'],
  features: ['streaming'],
  enabled: true,
  contextWindow: 128000,
  maxOutputTokens: 4096,
};

describe('parseModelPriceDraft', () => {
  it('converts dollar-per-million strings to per-token prices and omits empties', () => {
    expect(parseModelPriceDraft({ ...EMPTY_PRICE_DRAFT, input: '2.5', output: '10' })).toEqual({
      input: 0.0000025,
      output: 0.00001,
    });
  });

  it('throws on negative or non-numeric values', () => {
    expect(() => parseModelPriceDraft({ ...EMPTY_PRICE_DRAFT, input: '-1' })).toThrow(
      'Prices must be non-negative numbers',
    );
    expect(() => parseModelPriceDraft({ ...EMPTY_PRICE_DRAFT, output: 'abc' })).toThrow(
      'Prices must be non-negative numbers',
    );
  });
});

describe('priceDraftFromModel', () => {
  it('prefills per-million display strings from a price model', () => {
    const price = {
      pricingTiers: [{ isDefault: true, prices: { input: 0.000001, output: 0.000002 } }],
    } as unknown as ModelPrice;
    expect(priceDraftFromModel(price)).toMatchObject({ input: '1', output: '2' });
    expect(priceDraftFromModel(null)).toEqual(EMPTY_PRICE_DRAFT);
  });
});

describe('routingKeyGroups', () => {
  it('splits ready keys into automatic and explicit groups', () => {
    const keys = [
      key({ id: 'all-mode', modelBindings: [] }),
      key({ id: 'specific', modelBindings: [binding()] }),
      key({
        id: 'disabled',
        enabled: false,
        modelBindings: [binding({ id: 'b2' })],
      }),
      key({ id: 'other-provider', provider: 'anthropic', modelBindings: [binding()] }),
    ];
    const groups = routingKeyGroups('openai', keys);
    expect(groups.automaticKeys.map((k) => k.id)).toEqual(['all-mode']);
    expect(groups.explicitKeys.map((k) => k.id)).toEqual(['specific']);
  });
});

describe('buildCreateKeyDrafts', () => {
  it('lists unbound explicit keys and auto-selects the first', () => {
    const keys = [
      key({ id: 'k1', displayName: 'One', modelBindings: [binding()] }),
      key({
        id: 'k2',
        displayName: 'Two',
        modelBindings: [binding({ id: 'b2', gatewayModelId: 'other-model' })],
      }),
    ];
    const drafts = buildCreateKeyDrafts('openai', 'gpt-5-mini', keys);
    expect(drafts.map((d) => d.keyId)).toEqual(['k2']);
    expect(drafts[0]?.selected).toBe(true);
  });

  it('excludes All-mode keys because adding a binding materializes Specific mode', () => {
    const keys = [key({ id: 'all', modelBindings: [] })];
    expect(buildCreateKeyDrafts('openai', 'gpt-5-mini', keys)).toEqual([]);
  });
});

describe('buildEditKeyDrafts', () => {
  it('hydrates existing targets as selected and appends addable explicit keys', () => {
    const keys = [
      key({ id: 'k1', displayName: 'Primary', modelBindings: [binding()] }),
      key({
        id: 'k2',
        displayName: 'Backup',
        modelBindings: [binding({ id: 'b2', gatewayModelId: 'other' })],
      }),
    ];
    const drafts = buildEditKeyDrafts('openai', keys, [target]);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({
      keyId: 'k1',
      bindingId: 'b1',
      selected: true,
      upstreamModelId: 'gpt-5-mini-upstream',
      enabled: true,
      contextWindow: 128000,
    });
    expect(drafts[1]).toMatchObject({ keyId: 'k2', selected: false, bindingId: null });
  });

  it('keeps a target on a disabled key visible', () => {
    const disabledTarget: ModelBindingTarget = { ...target, keyId: 'k9' };
    const keys = [
      key({
        id: 'k9',
        enabled: false,
        credentials: [],
        modelBindings: [binding({ id: 'b1' })],
      }),
    ];
    const drafts = buildEditKeyDrafts('openai', keys, [disabledTarget]);
    expect(drafts[0]?.selected).toBe(true);
    expect(drafts[0]?.ready).toBe(false);
  });
});

describe('resolveBindingWrites', () => {
  const supported = ['chat-completions', 'responses'] as const;

  it('preserves existing scope and advanced fields for kept bindings', () => {
    const keys = [key({ id: 'k1', displayName: 'Primary', modelBindings: [binding()] })];
    const drafts = buildEditKeyDrafts('openai', keys, [target]);
    const { writes, deletes } = resolveBindingWrites({
      drafts,
      gatewayModelId: 'gpt-5-mini',
      family: 'chat',
      supportedEndpoints: supported,
    });
    expect(deletes).toEqual([]);
    expect(writes[0]).toMatchObject({
      keyId: 'k1',
      bindingId: 'b1',
      endpointTypes: ['chat-completions', 'responses'],
      features: ['streaming'],
      contextWindow: 128000,
    });
  });

  it('assigns the canonical intersected scope to newly selected keys', () => {
    const drafts = buildCreateKeyDrafts('openai', 'gpt-5-mini', [
      key({ id: 'k2', modelBindings: [binding({ gatewayModelId: 'other' })] }),
    ]);
    const { writes } = resolveBindingWrites({
      drafts,
      gatewayModelId: 'gpt-5-mini',
      family: 'chat',
      supportedEndpoints: supported,
    });
    expect(writes[0]?.bindingId).toBeUndefined();
    expect(writes[0]?.endpointTypes).toEqual(['chat-completions', 'responses']);
  });

  it('deletes bindings for deselected existing rows and ignores deselected new rows', () => {
    const keys = [key({ id: 'k1', displayName: 'Primary', modelBindings: [binding()] })];
    const drafts = buildEditKeyDrafts('openai', keys, [target]);
    drafts[0]!.selected = false;
    const { writes, deletes } = resolveBindingWrites({
      drafts,
      gatewayModelId: 'gpt-5-mini',
      family: 'chat',
    });
    expect(writes).toEqual([]);
    expect(deletes).toEqual([{ keyId: 'k1', bindingId: 'b1' }]);
  });
});
