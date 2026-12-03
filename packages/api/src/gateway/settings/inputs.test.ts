import { describe, expect, it } from 'vitest';
import { gatewaySettingsUpdateInput } from './inputs.js';

describe('gatewaySettingsUpdateInput', () => {
  it('defers provider normalization to the registry-aware service', () => {
    const config = {
      providers: [{ provider: 'openai', enabled: false }],
    };

    expect(gatewaySettingsUpdateInput({ enabled: true, config })).toEqual({
      enabled: true,
      config,
    });
  });
});
