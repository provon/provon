import { describe, expect, it } from 'vitest';
import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type { GatewayProjectRuntimeSnapshot } from '@provon/gateway/routing/types';
import { defaultGatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import { createGatewayDiagnosticModelReadinessResolver } from './model-readiness.js';

const runtimeSnapshot = {
  enabled: true,
  config: { autoRouter: { enabled: false } },
  targets: [
    {
      id: 'target-subq',
      provider: 'subq',
      providerKind: 'built_in',
      driverId: 'subq',
      displayName: 'SubQ',
      enabled: true,
      priority: 0,
      credentials: [{ id: 'credential-1', enabled: true, priority: 0 }],
      modelBindings: [
        {
          id: 'binding-1',
          gatewayModelId: 'subq/subq-snap-latest',
          normalizedGatewayModelId: 'subq/subq-snap-latest',
          upstreamModelId: 'subq-snap-latest',
          normalizedUpstreamModelId: 'subq-snap-latest',
          endpointTypes: ['decisions'],
          features: [],
          enabled: true,
        },
      ],
    },
  ],
} as unknown as GatewayProjectRuntimeSnapshot;

// Only the fields the model-selection manifest reads are populated.
const decisionMatrix = {
  generatedAt: 0,
  endpoints: [{ endpoint: 'decisions', paths: ['/decisions'] }],
  providers: [],
  keys: [
    {
      id: 'key-subq',
      provider: 'subq',
      driverId: 'subq',
      providerKind: 'built_in',
      displayName: 'SubQ',
      enabled: true,
      baseUrl: null,
      authType: 'byok',
      requiresCredential: true,
      priority: 0,
      credentialCount: 1,
      enabledCredentialCount: 1,
      endpoints: [{ endpoint: 'decisions', status: 'native', bridgesTo: null, features: [] }],
      modelBindings: [
        {
          id: 'binding-1',
          keyId: 'key-subq',
          gatewayModelId: 'subq/subq-snap-latest',
          upstreamModelId: 'subq-snap-latest',
          endpointTypes: ['decisions'],
          features: [],
          enabled: true,
        },
      ],
    },
  ],
} as unknown as GatewayCapabilityMatrix;

function resolver() {
  return createGatewayDiagnosticModelReadinessResolver({
    projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    providerRegistry: defaultGatewayProviderManifestRegistry,
    capabilityMatrixResolver: () => decisionMatrix,
    projectRuntimeResolver: async () => runtimeSnapshot,
  });
}

describe('createGatewayDiagnosticModelReadinessResolver', () => {
  it('accepts a decision-only model through the decisions endpoint', async () => {
    // The chat manifest cannot serve this model (it exposes no chat endpoint),
    // so readiness falls through to the decisions endpoint instead of failing.
    const result = await resolver().resolve('project-1', {
      model: 'subq/subq-snap-latest',
      features: ['json-mode'],
    });
    expect(result).toEqual({ status: 'ready', model: 'subq/subq-snap-latest', reason: null });
  });

  it('keeps auto on the chat path and reports Auto Router setup when it is off', async () => {
    const result = await resolver().resolve('project-1', {
      model: 'auto',
      features: ['json-mode'],
    });
    expect(result.status).toBe('setup_required');
    expect(result.reason).toContain('Auto Router');
  });

  it('reports a model that neither endpoint can serve', async () => {
    const result = await resolver().resolve('project-1', { model: 'openai/gpt-4o-mini' });
    expect(result.status).toBe('setup_required');
  });
});
