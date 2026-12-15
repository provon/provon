import { describe, expect, it } from 'vitest';
import { normalizeGatewaySettingsDocument } from './document.js';

describe('normalizeGatewaySettingsDocument', () => {
  it('materializes the guardrails safe default for legacy/empty documents', () => {
    const doc = normalizeGatewaySettingsDocument({});
    expect(doc.guardrails?.mode).toBe('enforce');
    expect(Array.isArray(doc.providers)).toBe(true);
  });

  it('keeps an explicit guardrails slice and composes rule plugins', () => {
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
    expect(doc.guardrails?.mode).toBe('audit');
    expect(doc.plugins).toMatchObject([{ id: 'provon.guard.pii', enabled: true }]);
  });

  it('normalizes partial input without throwing', () => {
    expect(() => normalizeGatewaySettingsDocument(null)).not.toThrow();
    expect(normalizeGatewaySettingsDocument('nope' as unknown).guardrails?.mode).toBe('enforce');
  });
});
