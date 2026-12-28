import { describe, expect, it } from 'vitest';
import { defaultGatewayTraceCaptureConfig } from '../telemetry/trace-capture.js';
import {
  gatewayAutoRouterEnabled,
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

  it('defaults observability trace capture to filtered with no check filters', () => {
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

  it('rejects capability-projected filter types from the persisted observability slice', () => {
    const normalized = normalizeGatewayConfig({
      observability: {
        traceCapture: {
          mode: 'filtered',
          includeModelReviews: false,
          filters: [
            { type: 'blocked_request' },
            { type: 'capability_audit' },
            { type: 'failed_response' },
            { type: 'decision_action', actions: ['block'] },
            { type: 'recovered_request' },
          ],
        },
      },
    });
    expect(normalized.observability).toEqual({
      traceCapture: { mode: 'filtered', filters: [{ type: 'recovered_request' }] },
    });
  });

  it('normalizes the generic plugin list shape without owning rule validation', () => {
    // Guardrail rule normalization/defaults live in the guardrails package;
    // gateway only keeps the domain-agnostic plugin shape here.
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

  it('enables Auto Router unless a project explicitly disables it', () => {
    expect(gatewayAutoRouterEnabled({})).toBe(true);
    expect(gatewayAutoRouterEnabled(null)).toBe(true);
    expect(gatewayAutoRouterEnabled({ autoRouter: { enabled: true } })).toBe(true);
    expect(gatewayAutoRouterEnabled({ autoRouter: { enabled: false } })).toBe(false);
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
