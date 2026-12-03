import { describe, expect, it } from 'vitest';
import { normalizeCreateProviderKeyPayload } from './provider-key-payload';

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
