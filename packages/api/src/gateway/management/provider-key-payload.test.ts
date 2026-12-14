import { describe, expect, it } from 'vitest';
import {
  normalizeCapabilityPayload,
  normalizeCreateProviderKeyPayload,
} from './provider-key-payload';

describe('custom provider id reservation', () => {
  it('rejects the decision-models inventory route segment', () => {
    const result = normalizeCreateProviderKeyPayload(
      {
        provider: 'decision-models',
        providerKind: 'custom',
        driverId: 'systemone',
        displayName: 'My decisions',
      },
      undefined,
    );

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(409);
  });

  it('accepts a custom provider id outside the reserved route segments', () => {
    const result = normalizeCreateProviderKeyPayload(
      {
        provider: 'my-decisions',
        providerKind: 'custom',
        driverId: 'systemone',
        displayName: 'My decisions',
      },
      undefined,
    );

    expect(result).toMatchObject({
      provider: 'my-decisions',
      driverId: 'systemone',
      providerKind: 'custom',
    });
  });
});

describe('normalizeCapabilityPayload endpoint scope', () => {
  it('defaults an omitted scope to chat completions', () => {
    const result = normalizeCapabilityPayload({ gatewayModelId: 'gpt-6.2-astra-fast' });

    expect(result).toMatchObject({ endpointTypes: ['chat-completions'] });
  });

  it('keeps an explicit empty scope as the all-endpoints wildcard', () => {
    const result = normalizeCapabilityPayload({
      gatewayModelId: 'gpt-6.2-astra-fast',
      endpointTypes: [],
    });

    expect(result).toMatchObject({ endpointTypes: [] });
  });

  it('filters unknown endpoint values while retaining valid scopes', () => {
    const result = normalizeCapabilityPayload({
      gatewayModelId: 'gpt-6.2-astra-fast',
      endpointTypes: ['chat-completions', 'not-an-endpoint'],
    });

    expect(result).toMatchObject({ endpointTypes: ['chat-completions'] });
  });
});
