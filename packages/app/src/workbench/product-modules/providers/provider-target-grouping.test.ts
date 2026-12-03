import { describe, expect, it } from 'vitest';
import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';

describe('provider target grouping', () => {
  it('groups custom providers under their protocol driver', () => {
    expect(
      targetBelongsToProviderGroup('openai-compatible', {
        provider: 'custom',
        driverId: 'openai-compatible',
        providerKind: 'custom',
      }),
    ).toBe(true);
  });

  it('does not group preset targets under a different provider', () => {
    expect(
      targetBelongsToProviderGroup('openai-compatible', {
        provider: 'openai',
        driverId: 'openai',
        providerKind: 'preset',
      }),
    ).toBe(false);
  });
});
