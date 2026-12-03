import { describe, expect, it } from 'vitest';
import { modelContextWindow } from './model-context-window.js';
import type { GatewayProviderKeyRuntimeTargetProjection } from '../providers/keys.js';
describe('modelContextWindow', () => {
  it('matches enabled model bindings and ignores unknown or invalid windows', () => {
    const targets = [
      {
        modelBindings: [
          { enabled: false, gatewayModelId: 'disabled', contextWindow: 8000 },
          {
            enabled: true,
            gatewayModelId: 'Model',
            normalizedGatewayModelId: 'model',
            contextWindow: 128000,
          },
          { enabled: true, gatewayModelId: 'invalid', contextWindow: 0 },
        ],
      },
    ] as unknown as GatewayProviderKeyRuntimeTargetProjection[];
    expect(modelContextWindow(targets, ' MODEL ')).toBe(128000);
    expect(modelContextWindow(targets, 'disabled')).toBeNull();
    expect(modelContextWindow(targets, 'missing')).toBeNull();
    expect(modelContextWindow(targets, 'invalid')).toBeNull();
  });
});
