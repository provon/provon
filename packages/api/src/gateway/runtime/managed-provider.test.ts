import { describe, expect, it } from 'vitest';
import { managedProviderModelNames, loadManagedProvider } from './managed-provider.js';

const snapshot = {
  organizationId: 'operator',
  projectId: 'managed-models',
  enabled: true,
  config: {
    providers: [],
    autoRouter: { enabled: true },
    modelPolicies: [
      {
        id: 'flash',
        modelPattern: 'provon/deepseek-flash',
        primary: { provider: 'deepseek', targetId: 'ds' },
      },
    ],
  },
  observability: { traceCapture: { mode: 'off' } },
  plugins: [],
  usagePolicies: [],
  updatedAt: 1,
  targets: [
    {
      id: 'ds',
      provider: 'deepseek',
      driverId: 'deepseek',
      providerKind: 'preset',
      displayName: 'ds',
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
      credentials: [{ id: 'k', secret: 'ds-secret', enabled: true, priority: 0, updatedAt: 1 }],
      modelBindings: [
        {
          id: 'b',
          gatewayModelId: 'provon/deepseek-flash',
          normalizedGatewayModelId: 'provon/deepseek-flash',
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
const projectJson = JSON.stringify(snapshot);

describe('loadManagedProvider', () => {
  it('returns null when the managed provider is not configured', () => {
    expect(loadManagedProvider({})).toBeNull();
    expect(loadManagedProvider({ PROVON_PROVIDER_PROJECT_JSON: '  ' })).toBeNull();
  });

  it('builds the validated project and its public model ids', () => {
    const settings = loadManagedProvider({
      PROVON_PROVIDER_PROJECT_JSON: projectJson,
      PROVON_PROVIDER_CREDENTIALS_JSON: JSON.stringify({ 'ds-secret': { apiKey: 'sk' } }),
    });
    expect(settings?.modelIds).toEqual(['provon/deepseek-flash']);
    expect(settings?.project.resolveCredential('ds-secret')).toEqual({ apiKey: 'sk' });
  });

  it('fails startup on missing or malformed credentials', () => {
    expect(() => loadManagedProvider({ PROVON_PROVIDER_PROJECT_JSON: projectJson })).toThrow(
      'Missing credential binding: ds-secret',
    );
    expect(() =>
      loadManagedProvider({
        PROVON_PROVIDER_PROJECT_JSON: projectJson,
        PROVON_PROVIDER_CREDENTIALS_JSON: '[]',
      }),
    ).toThrow('must be an object');
    expect(() =>
      loadManagedProvider({
        PROVON_PROVIDER_PROJECT_JSON: projectJson,
        PROVON_PROVIDER_CREDENTIALS_JSON: JSON.stringify({ 'ds-secret': { apiKey: '' } }),
      }),
    ).toThrow('Credential ds-secret requires apiKey');
  });
});

describe('managedProviderModelNames', () => {
  it('reads public names without credentials and is undefined when unconfigured', () => {
    expect(managedProviderModelNames({})).toBeUndefined();
    expect(managedProviderModelNames({ PROVON_PROVIDER_PROJECT_JSON: projectJson })).toEqual([
      'provon/deepseek-flash',
    ]);
  });
});
