import { describe, expect, it } from 'vitest';
import { createManagedProviderProject } from './managed-project.js';
import {
  createManagedProviderProjection,
  ManagedProviderProjectionError,
} from './managed-projection.js';
import {
  managedProjectCredentials,
  managedProjectSnapshot,
} from './__fixtures__/managed-model-targets.js';

function template() {
  return createManagedProviderProject({
    snapshot: managedProjectSnapshot(),
    credentials: managedProjectCredentials,
  });
}

describe('createManagedProviderProjection', () => {
  it('projects an approved D1 row onto the valid managed project contract', () => {
    const project = createManagedProviderProjection({
      template: template(),
      credentials: managedProjectCredentials,
      targets: [
        {
          id: 'ptb-deepseek',
          provider: 'deepseek',
          driverId: 'deepseek',
          publicModels: ['provon/deepseek-flash'],
          upstreamModels: ['deepseek-v3'],
          baseUrl: 'https://operator.example.test/v1',
        },
      ],
      now: () => 7,
    });

    expect(project).not.toBeNull();
    const target = project!.snapshot.targets.find((row) => row.id === 'ptb-deepseek');
    expect(target).toBeDefined();
    expect(target?.baseUrl).toBe('https://operator.example.test/v1');
    expect(target?.modelBindings[0]?.upstreamModelId).toBe('deepseek-v3');
    // Caps and protocol metadata come from the matched template binding.
    expect(project!.modelCaps('provon/deepseek-flash')?.inputCapTokens).toBe(65536);
    expect(project!.resolveCredential('deepseek-official-secret')?.apiKey).toBe('sk-deepseek');
    expect(project!.snapshot.config.modelPolicies?.[0]?.primary.targetId).toBe('ptb-deepseek');
  });

  it('omits env-template targets that are absent from the approved list', () => {
    const project = createManagedProviderProjection({
      template: template(),
      credentials: managedProjectCredentials,
      targets: [
        {
          id: 'ptb-deepseek',
          provider: 'deepseek',
          driverId: 'deepseek',
          publicModels: ['provon/deepseek-flash'],
          upstreamModels: ['deepseek-chat'],
          baseUrl: null,
        },
      ],
    });

    expect(project?.snapshot.targets.map((row) => row.id)).toEqual(['ptb-deepseek']);
    expect(project?.snapshot.targets.find((row) => row.id === 'cf-ai')).toBeUndefined();
  });

  it('returns null when no approved target remains after admin deletion', () => {
    expect(
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [],
      }),
    ).toBeNull();
  });

  it('fails closed on an unknown driver instead of using a template fallback', () => {
    expect(() =>
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [
          {
            id: 'ptb-bad-driver',
            provider: 'not-a-provider',
            driverId: 'not-a-provider',
            publicModels: ['provon/x'],
            upstreamModels: ['x-1'],
            baseUrl: null,
          },
        ],
      }),
    ).toThrow(ManagedProviderProjectionError);
  });

  it('fails closed when an approved target has no vendor template or credential', () => {
    expect(() =>
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [
          {
            id: 'ptb-missing-template',
            provider: 'openai',
            driverId: 'openai',
            publicModels: ['provon/openai-x'],
            upstreamModels: ['openai-x'],
            baseUrl: null,
          },
        ],
      }),
    ).toThrow(/vendor execution template/);
  });

  it('fails closed when parallel model lists have mismatched lengths', () => {
    expect(() =>
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [
          {
            id: 'ptb-shape',
            provider: 'deepseek',
            driverId: 'deepseek',
            publicModels: ['provon/a', 'provon/b'],
            upstreamModels: ['vendor-a'],
            baseUrl: null,
          },
        ],
      }),
    ).toThrow(/parallel publicModels and upstreamModels/);
  });

  it('serves multiple managed providers side by side, each with its own alias and caps', () => {
    const twoVendorTemplate = createManagedProviderProject({
      snapshot: {
        organizationId: 'operator',
        projectId: 'managed-models',
        enabled: true,
        config: { providers: [], modelPolicies: [] },
        observability: { traceCapture: { mode: 'off' } },
        plugins: [],
        usagePolicies: [],
        updatedAt: 1,
        targets: [
          {
            id: 'tpl-deepseek',
            provider: 'deepseek',
            driverId: 'deepseek',
            providerKind: 'preset',
            displayName: 'DeepSeek',
            enabled: true,
            authType: 'byok',
            baseUrl: null,
            endpointConfig: null,
            authScheme: { kind: 'bearer' },
            priority: 0,
            timeoutMs: null,
            retryPolicy: null,
            fallbackPolicy: null,
            circuitBreakerPolicy: null,
            headerOverrides: {},
            updatedAt: 1,
            credentials: [
              { id: 'k-ds', secret: 'ds-secret', enabled: true, priority: 0, updatedAt: 1 },
            ],
            modelBindings: [
              {
                id: 'b-ds',
                gatewayModelId: 'provon/deepseek-flash',
                normalizedGatewayModelId: 'provon/deepseek-flash',
                upstreamModelId: 'deepseek-chat',
                normalizedUpstreamModelId: 'deepseek-chat',
                endpointTypes: ['chat-completions'],
                features: [],
                enabled: true,
                source: 'manual',
                contextWindow: 65536,
                maxOutputTokens: 8192,
              },
            ],
          },
          {
            id: 'tpl-zai',
            provider: 'zai',
            driverId: 'openai-compatible',
            providerKind: 'preset',
            displayName: 'Z.ai',
            enabled: true,
            authType: 'byok',
            baseUrl: null,
            endpointConfig: null,
            authScheme: { kind: 'bearer' },
            priority: 1,
            timeoutMs: null,
            retryPolicy: null,
            fallbackPolicy: null,
            circuitBreakerPolicy: null,
            headerOverrides: {},
            updatedAt: 1,
            credentials: [
              { id: 'k-zai', secret: 'zai-secret', enabled: true, priority: 0, updatedAt: 1 },
            ],
            modelBindings: [
              {
                id: 'b-zai',
                gatewayModelId: 'provon/glm-5.3-flash',
                normalizedGatewayModelId: 'provon/glm-5.3-flash',
                upstreamModelId: 'glm-5.3-flash',
                normalizedUpstreamModelId: 'glm-5.3-flash',
                endpointTypes: ['chat-completions'],
                features: [],
                enabled: true,
                source: 'manual',
                contextWindow: 1_048_576,
                maxOutputTokens: 16_384,
              },
            ],
          },
        ],
      },
      credentials: {
        'ds-secret': { apiKey: 'sk-ds' },
        'zai-secret': { apiKey: 'sk-zai' },
      },
    });

    const project = createManagedProviderProjection({
      template: twoVendorTemplate,
      credentials: {
        'ds-secret': { apiKey: 'sk-ds' },
        'zai-secret': { apiKey: 'sk-zai' },
      },
      targets: [
        {
          id: 'ptb-deepseek',
          provider: 'deepseek',
          driverId: 'deepseek',
          publicModels: [],
          upstreamModels: [],
          baseUrl: 'https://ds.example/v1',
          routings: [
            {
              publicModel: 'provon/deepseek-flash',
              upstreamModel: 'deepseek-chat',
              contextWindow: 65536,
              maxOutputTokens: 8192,
            },
          ],
        },
        {
          id: 'ptb-zai',
          provider: 'zai',
          driverId: 'openai-compatible',
          publicModels: [],
          upstreamModels: [],
          baseUrl: 'https://zai.example/v1',
          routings: [
            {
              publicModel: 'provon/glm-5.3-flash',
              upstreamModel: 'glm-5.3-flash',
              contextWindow: 1_048_576,
              maxOutputTokens: 16_384,
            },
          ],
        },
      ],
    });

    expect(project).not.toBeNull();
    expect(project!.snapshot.targets.map((row) => row.id).sort()).toEqual([
      'ptb-deepseek',
      'ptb-zai',
    ]);
    expect(
      project!
        .models()
        .map((model) => model.id)
        .sort(),
    ).toEqual(['provon/deepseek-flash', 'provon/glm-5.3-flash']);
    expect(project!.modelCaps('provon/deepseek-flash')?.inputCapTokens).toBe(65536);
    expect(project!.modelCaps('provon/glm-5.3-flash')?.inputCapTokens).toBe(1_048_576);
    expect(project!.resolveCredential('ds-secret')?.apiKey).toBe('sk-ds');
    expect(project!.resolveCredential('zai-secret')?.apiKey).toBe('sk-zai');
  });

  it('accepts structured routings whose operator caps override the template caps', () => {
    const project = createManagedProviderProjection({
      template: template(),
      credentials: managedProjectCredentials,
      targets: [
        {
          id: 'ptb-routings',
          provider: 'deepseek',
          driverId: 'deepseek',
          publicModels: [],
          upstreamModels: [],
          baseUrl: null,
          routings: [
            {
              publicModel: 'provon/deepseek-flash',
              upstreamModel: 'deepseek-chat',
              contextWindow: 128_000,
              maxOutputTokens: 16_000,
            },
          ],
        },
      ],
    });

    const binding = project!.snapshot.targets[0]!.modelBindings[0]!;
    expect(binding.contextWindow).toBe(128_000);
    expect(binding.maxOutputTokens).toBe(16_000);
    // Protocol facts still come from the template binding.
    expect(binding.features).toEqual(['streaming', 'tool-calling']);
    expect(project!.modelCaps('provon/deepseek-flash')?.inputCapTokens).toBe(128_000);
  });

  it('fails closed when structured routing caps are invalid', () => {
    expect(() =>
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [
          {
            id: 'ptb-bad-caps',
            provider: 'deepseek',
            driverId: 'deepseek',
            publicModels: [],
            upstreamModels: [],
            baseUrl: null,
            routings: [
              {
                publicModel: 'provon/deepseek-flash',
                upstreamModel: 'deepseek-chat',
                contextWindow: 1024,
                maxOutputTokens: 4096,
              },
            ],
          },
        ],
      }),
    ).toThrow(/lacks valid capacity caps/);
  });

  it('rejects mixing structured routings with parallel model arrays', () => {
    expect(() =>
      createManagedProviderProjection({
        template: template(),
        credentials: managedProjectCredentials,
        targets: [
          {
            id: 'ptb-mixed',
            provider: 'deepseek',
            driverId: 'deepseek',
            publicModels: ['provon/deepseek-flash'],
            upstreamModels: ['deepseek-chat'],
            baseUrl: null,
            routings: [
              {
                publicModel: 'provon/deepseek-flash',
                upstreamModel: 'deepseek-chat',
                contextWindow: 1024,
                maxOutputTokens: 128,
              },
            ],
          },
        ],
      }),
    ).toThrow(/either routings or parallel model arrays/);
  });
});
