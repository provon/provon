import { describe, expect, it } from 'vitest';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import { defaultGatewayProviderRegistry } from '@provon/gateway/providers/registry';
import {
  decisionAnswerContent,
  defaultDecisionModel,
  isDecisionModelRoute,
} from './model-invoker.js';

const providerRegistry = defaultGatewayProviderRegistry;

function snapshot(
  targets: readonly {
    provider: string;
    enabled?: boolean;
    credentialEnabled?: boolean;
    bindings?: readonly { gatewayModelId: string; endpoints: string[]; enabled?: boolean }[];
  }[],
): GatewayProjectRuntimeSnapshot {
  return {
    targets: targets.map((target, index) => ({
      id: `target-${index}`,
      provider: target.provider,
      driverId: target.provider,
      providerKind: 'built_in',
      displayName: target.provider,
      enabled: target.enabled ?? true,
      authType: 'byok',
      baseUrl: null,
      endpointConfig: null,
      authScheme: null,
      priority: index,
      timeoutMs: null,
      fallbackPolicy: null,
      retryPolicy: null,
      circuitBreakerPolicy: null,
      headerOverrides: {},
      updatedAt: 0,
      credentials: [
        {
          id: `credential-${index}`,
          secret: 'sealed',
          enabled: target.credentialEnabled ?? true,
          priority: 0,
          updatedAt: 0,
        },
      ],
      modelBindings: (target.bindings ?? []).map((binding, bindingIndex) => ({
        id: `binding-${index}-${bindingIndex}`,
        gatewayModelId: binding.gatewayModelId,
        normalizedGatewayModelId: binding.gatewayModelId.toLowerCase(),
        upstreamModelId: binding.gatewayModelId,
        normalizedUpstreamModelId: binding.gatewayModelId.toLowerCase(),
        endpointTypes: binding.endpoints as never,
        features: [],
        enabled: binding.enabled ?? true,
        source: 'manual',
        contextWindow: null,
        maxOutputTokens: null,
      })),
    })),
  } as unknown as GatewayProjectRuntimeSnapshot;
}

describe('guardrail decision model routing', () => {
  it('uses explicit decision bindings to select the decision endpoint', () => {
    const runtimeSnapshot = snapshot([
      {
        provider: 'subq',
        bindings: [{ gatewayModelId: 'subq/subq-snap-latest', endpoints: ['decisions'] }],
      },
    ]);
    expect(
      isDecisionModelRoute({
        model: 'subq/subq-snap-latest',
        runtimeSnapshot,
        providerRegistry,
      }),
    ).toBe(true);
    expect(
      isDecisionModelRoute({
        model: 'gpt-4o-mini',
        runtimeSnapshot,
        providerRegistry,
      }),
    ).toBe(false);
  });

  it('classifies an unbound decision-provider model through its manifest', () => {
    expect(
      isDecisionModelRoute({
        model: 'subq/subq-snap-latest',
        providerRegistry,
      }),
    ).toBe(true);
    expect(
      isDecisionModelRoute({
        model: 'subq-snap-latest',
        providerRegistry,
      }),
    ).toBe(true);
    expect(isDecisionModelRoute({ model: 'openai/gpt-4o-mini', providerRegistry })).toBe(false);
  });

  it('defaults to the first enabled decision binding or catalog model', () => {
    const runtimeSnapshot = snapshot([
      { provider: 'openai' },
      {
        provider: 'subq',
        bindings: [{ gatewayModelId: 'subq/subq-snap-latest', endpoints: ['decisions'] }],
      },
    ]);
    expect(defaultDecisionModel({ runtimeSnapshot, providerRegistry })).toBe(
      'subq/subq-snap-latest',
    );
    expect(
      defaultDecisionModel({
        runtimeSnapshot: snapshot([{ provider: 'subq' }]),
        providerRegistry,
      }),
    ).toBe('subq/subq-snap-latest');
    expect(
      defaultDecisionModel({
        runtimeSnapshot: snapshot([{ provider: 'subq', credentialEnabled: false }]),
        providerRegistry,
      }),
    ).toBeNull();
  });
});

describe('decision answer projection', () => {
  it('projects choice answers into the checker JSON contract', () => {
    const content = decisionAnswerContent(
      JSON.stringify({
        answers: {
          verdict: { type: 'choice', choice: 'Block' },
          category: { type: 'choice', choice: 'instruction_override' },
        },
      }),
      {
        state: 'text',
        verdictQuestion: 'verdict',
        categoryQuestion: 'category',
        questions: {},
      },
    );
    expect(JSON.parse(content)).toEqual({
      verdict: 'block',
      category: 'instruction_override',
    });
  });

  it('drops the sentinel none category and rejects a missing verdict', () => {
    expect(
      JSON.parse(
        decisionAnswerContent(
          JSON.stringify({
            answers: { verdict: { type: 'choice', choice: 'allow' }, category: { choice: 'none' } },
          }),
          { state: 'text', categoryQuestion: 'category', questions: {} },
        ),
      ),
    ).toEqual({ verdict: 'allow', category: null });
    expect(() =>
      decisionAnswerContent(JSON.stringify({ answers: {} }), {
        state: 'text',
        questions: {},
      }),
    ).toThrow(/verdict/);
  });
});
