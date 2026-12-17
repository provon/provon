import { describe, expect, it } from 'vitest';
import { normalizeGatewaySettingsDocument } from './document.js';

describe('normalizeGatewaySettingsDocument', () => {
  it('materializes the gateway defaults for empty documents', () => {
    const doc = normalizeGatewaySettingsDocument({});
    expect(Array.isArray(doc.providers)).toBe(true);
    expect((doc as Record<string, unknown>).guardrails).toBeUndefined();
    expect((doc as Record<string, unknown>).plugins).toBeUndefined();
  });

  it('ignores legacy guardrails and plugin slices from config_json', () => {
    const doc = normalizeGatewaySettingsDocument({
      providers: [],
      guardrails: { mode: 'audit' },
      plugins: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'block', categories: ['email'] },
        },
      ],
    });
    expect((doc as Record<string, unknown>).guardrails).toBeUndefined();
    expect((doc as Record<string, unknown>).plugins).toBeUndefined();
  });

  it('normalizes partial input without throwing', () => {
    expect(() => normalizeGatewaySettingsDocument(null)).not.toThrow();
    expect(normalizeGatewaySettingsDocument('nope' as unknown).providers).toEqual([]);
  });
});
