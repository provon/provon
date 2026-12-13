import { describe, expect, it } from 'vitest';
import { defaultGatewayTraceCaptureConfig } from '../telemetry/trace-capture.js';
import {
  mergeGatewaySecrets,
  normalizeGatewayConfig,
  normalizeGatewaySecret,
  removeGatewaySecrets,
} from './schema.js';

describe('Gateway settings secrets', () => {
  it('merges provider secret patches', () => {
    expect(
      mergeGatewaySecrets(
        { providers: { openai: { apiKey: 'sk-old' } } },
        { providers: { anthropic: { apiKey: 'sk-ant' }, openai: { apiKey: 'sk-new' } } },
      ),
    ).toEqual({
      providers: {
        openai: { apiKey: 'sk-new' },
        anthropic: { apiKey: 'sk-ant' },
      },
    });
  });

  it('removes selected provider secrets', () => {
    expect(
      removeGatewaySecrets(
        {
          providers: {
            openai: { apiKey: 'sk-openai' },
            anthropic: { apiKey: 'sk-anthropic' },
          },
        },
        ['openai'],
      ),
    ).toEqual({
      providers: {
        anthropic: { apiKey: 'sk-anthropic' },
      },
    });
  });

  it('normalizes provider retry policies', () => {
    expect(
      normalizeGatewayConfig({
        providers: [
          {
            provider: 'OPENAI',
            enabled: true,
            retryPolicy: {
              maxRetries: 2,
              statusCodes: [429, 429, 503, 999],
              statusRanges: [{ from: 500, to: 599 }],
              networkErrors: true,
            },
          },
        ],
      }),
    ).toEqual({
      observability: { traceCapture: defaultGatewayTraceCaptureConfig() },
      guardrails: { mode: 'enforce' },
      providers: [
        {
          provider: 'openai',
          enabled: true,
          retryPolicy: {
            enabled: true,
            maxRetries: 2,
            statusCodes: [429, 503],
            statusRanges: [{ from: 500, to: 599 }],
            networkErrors: true,
            followRetryAfter: true,
            maxRetryAfterMs: 60_000,
            baseDelayMs: 250,
            maxDelayMs: 2_000,
          },
        },
      ],
    });
  });

  it('normalizes the load balance policy', () => {
    expect(
      normalizeGatewayConfig({
        providers: [
          {
            provider: 'openai',
            enabled: true,
            loadBalance: { enabled: true, strategy: 'round-robin' },
          },
          {
            provider: 'anthropic',
            enabled: true,
            loadBalance: { enabled: true, strategy: 'unknown' },
          },
        ],
      }),
    ).toEqual({
      observability: { traceCapture: defaultGatewayTraceCaptureConfig() },
      guardrails: { mode: 'enforce' },
      providers: [
        {
          provider: 'openai',
          enabled: true,
          loadBalance: { enabled: true, strategy: 'round-robin' },
        },
        {
          provider: 'anthropic',
          enabled: true,
          loadBalance: { enabled: true, strategy: 'round-robin' },
        },
      ],
    });
  });

  it('normalizes additional provider API keys and drops duplicates of the primary key', () => {
    expect(
      normalizeGatewaySecret({
        providers: {
          openai: {
            apiKey: 'sk-primary',
            additionalApiKeys: ['sk-primary', 'sk-2', 'sk-2', 'sk-3'],
          },
        },
      }),
    ).toEqual({
      providers: {
        openai: {
          apiKey: 'sk-primary',
          additionalApiKeys: ['sk-2', 'sk-3'],
        },
      },
    });
  });

  it('defaults observability trace capture to filtered with no diagnostic filters', () => {
    const defaults = defaultGatewayTraceCaptureConfig();
    expect(defaults).toEqual({ mode: 'filtered', filters: [] });
    for (const config of [
      undefined,
      {},
      { observability: {} },
      { observability: { traceCapture: { mode: 'invalid' } } },
    ]) {
      expect(normalizeGatewayConfig(config).observability).toEqual({
        traceCapture: { mode: 'filtered', filters: [] },
      });
    }
    expect(normalizeGatewayConfig({ providers: [] }).observability).toEqual({
      traceCapture: { mode: 'filtered', filters: [] },
    });
    expect(
      normalizeGatewayConfig({
        observability: { traceCapture: { mode: 'all', includeModelReviews: false } },
        providers: [],
      }).observability,
    ).toEqual({
      traceCapture: { mode: 'all' },
    });
    expect(
      normalizeGatewayConfig({
        observability: {
          traceCapture: {
            mode: 'filtered',
            filters: [
              { type: 'duration_ms', op: 'gte', value: 10_000 },
              { type: 'status_code', codes: [429, 999], ranges: [{ from: 500, to: 599 }] },
            ],
          },
        },
        providers: [],
      }).observability,
    ).toEqual({
      traceCapture: {
        mode: 'filtered',
        filters: [
          { type: 'duration_ms', op: 'gte', value: 10_000 },
          { type: 'status_code', codes: [429], ranges: [{ from: 500, to: 599 }] },
        ],
      },
    });
  });

  it('rejects guardrail evidence fields from the observability slice', () => {
    const normalized = normalizeGatewayConfig({
      observability: {
        traceCapture: {
          mode: 'filtered',
          includeModelReviews: false,
          filters: [
            { type: 'blocked_request' },
            { type: 'guardrail_audit' },
            { type: 'failed_response' },
            { type: 'guardrail_action', actions: ['block'] },
            { type: 'recovered_request' },
          ],
        },
      },
    });
    expect(normalized.observability).toEqual({
      traceCapture: { mode: 'filtered', filters: [{ type: 'recovered_request' }] },
    });
  });

  it('normalizes gateway guardrails settings', () => {
    expect(normalizeGatewayConfig({ providers: [] }).guardrails).toEqual({
      mode: 'enforce',
    });
    expect(normalizeGatewayConfig({ providers: [], guardrails: {} }).guardrails).toEqual({
      mode: 'enforce',
    });
    expect(
      normalizeGatewayConfig({
        providers: [],
        guardrails: { mode: 'off' },
      }).guardrails,
    ).toEqual({
      mode: 'off',
    });
    expect(
      normalizeGatewayConfig({
        providers: [],
        guardrails: {
          mode: 'enforce',
        },
        plugins: [
          {
            id: 'provon.guard.estimated-input-tokens',
            enabled: true,
            priority: 200,
            config: { action: 'block', limit: 64000 },
          },
          {
            id: '',
            enabled: true,
          },
        ],
      }).guardrails,
    ).toEqual({
      mode: 'enforce',
    });
    expect(
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.estimated-input-tokens',
            enabled: true,
            priority: 200,
            config: { action: 'block', limit: 64000 },
          },
          {
            id: '',
            enabled: true,
          },
        ],
      }).plugins,
    ).toEqual([
      {
        id: 'provon.guard.estimated-input-tokens',
        enabled: true,
        priority: 200,
        config: { action: 'block', limit: 64000 },
      },
    ]);
  });
});

describe('normalizeGatewayConfig routing policy', () => {
  it('normalizes routing policy health filters and scorer weights', () => {
    const normalized = normalizeGatewayConfig({
      routingPolicy: {
        filters: {
          health: { excludeUnavailable: true },
        },
        scorer: {
          strategy: 'least-busy',
          weights: { load: 2, latency: 0.5, unknown: 1 },
        },
        tieBreaker: 'random',
      },
    });
    expect(normalized.routingPolicy).toEqual({
      filters: {
        health: { excludeUnavailable: true },
      },
      scorer: {
        strategy: 'least-busy',
        weights: { latency: 0.5, load: 2 },
      },
      tieBreaker: 'random',
    });
  });

  it('ignores removed flat routing policy fields', () => {
    const normalized = normalizeGatewayConfig({
      routingPolicy: {
        health: { excludeUnavailable: true },
        strategy: 'least-busy',
        weights: { load: 2 },
      },
    });

    expect(normalized.routingPolicy).toBeUndefined();
  });

  it('normalizes model policies through the routing model policy normalizer', () => {
    const normalized = normalizeGatewayConfig({
      modelPolicies: [
        {
          modelPattern: ' GPT-4O ',
          primary: { provider: 'OPENAI', targetId: 'target_openai' },
        },
      ],
    });

    expect(normalized.modelPolicies).toEqual([
      {
        id: 'gpt-4o',
        modelPattern: 'gpt-4o',
        primary: { provider: 'openai', targetId: 'target_openai' },
      },
    ]);
  });
});

describe('guardrail category validation', () => {
  it('rejects unknown sensitive-content categories instead of silently disabling the guard', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', categories: ['email', 'emal'] },
          },
        ],
      }),
    ).toThrow(/unknown pii guardrail category/);

    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.secret-leak',
            enabled: true,
            config: { categories: ['jwt', 'ssn'] },
          },
        ],
      }),
    ).toThrow(/unknown secret guardrail category/);
  });

  it('accepts known categories', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'audit', categories: ['email', 'credit_card', 'ssn', 'ipv4'] },
          },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects unknown stream modes', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', streamMode: 'inline' },
          },
        ],
      }),
    ).toThrow(/streamMode must be 'chunk' or 'segment'/);
  });

  it('rejects unknown redaction modes', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'transform', redactionMode: 'stable' },
          },
        ],
      }),
    ).toThrow(/redactionMode must be one of placeholder, masking, pseudonymization/);
  });

  it('accepts placeholder, masking and pseudonymization redaction modes', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'transform', redactionMode: 'masking' },
          },
          {
            id: 'provon.guard.secret-leak',
            enabled: true,
            config: { action: 'block', redactionMode: 'pseudonymization' },
          },
        ],
      }),
    ).not.toThrow();
  });

  it('rejects non-boolean unmask settings and accepts explicit booleans', () => {
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'transform', unmask: 'yes' },
          },
        ],
      }),
    ).toThrow(/unmask must be a boolean/);

    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [
          {
            id: 'provon.guard.secret-leak',
            enabled: true,
            config: { action: 'block', unmask: false },
          },
        ],
      }),
    ).not.toThrow();
  });
});

describe('guardrail action validation', () => {
  const normalizeGuardrailPlugin = (config: Record<string, unknown>, id: string) =>
    normalizeGatewayConfig({
      providers: [],
      plugins: [{ id, enabled: true, config }],
    });

  it('rejects an unrecognized action instead of defaulting it to audit', () => {
    expect(() => normalizeGuardrailPlugin({ action: 'log_only' }, 'provon.guard.pii')).toThrow(
      /action must be one of/,
    );
  });

  it('rejects transform on a rule with no rewrite path', () => {
    expect(() =>
      normalizeGuardrailPlugin(
        { action: 'transform', maxRepeats: 2 },
        'provon.guard.same-tool-call',
      ),
    ).toThrow(/does not support action 'transform'/);
  });

  it('rejects transform on the injection and semantic guards', () => {
    expect(() =>
      normalizeGuardrailPlugin({ action: 'transform' }, 'provon.guard.injection'),
    ).toThrow(/does not support action 'transform'/);
    expect(() =>
      normalizeGuardrailPlugin({ action: 'transform' }, 'provon.guard.semantic'),
    ).toThrow(/does not support action 'transform'/);
  });

  it('accepts the full action vocabulary on the sensitive-content rules', () => {
    for (const id of ['provon.guard.pii', 'provon.guard.secret-leak']) {
      for (const action of ['audit', 'block', 'transform']) {
        expect(() => normalizeGuardrailPlugin({ action }, id)).not.toThrow();
      }
    }
  });

  it('accepts an absent action and ignores non-guardrail plugins', () => {
    expect(() =>
      normalizeGuardrailPlugin({ limit: 64_000 }, 'provon.guard.estimated-input-tokens'),
    ).not.toThrow();
    expect(() =>
      normalizeGatewayConfig({
        providers: [],
        plugins: [{ id: 'provon.usage-limits', enabled: true, config: { action: 'anything' } }],
      }),
    ).not.toThrow();
  });
});
