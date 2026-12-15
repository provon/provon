import { describe, expect, it, vi } from 'vitest';
import {
  createGuardrailToolCheckPolicySource,
  normalizeGatewayToolCheckPolicy,
} from './tool-check-settings.js';

describe('normalizeGatewayToolCheckPolicy', () => {
  it('treats a missing settings document as protection off', () => {
    expect(normalizeGatewayToolCheckPolicy(null)).toEqual({
      config: { mode: 'off' },
      rules: [],
    });
    expect(normalizeGatewayToolCheckPolicy(undefined)).toEqual({
      config: { mode: 'off' },
      rules: [],
    });
  });

  it('normalizes the guardrails slice and rules from the raw document', () => {
    expect(
      normalizeGatewayToolCheckPolicy({
        providers: [{ provider: 'openai', enabled: true }],
        guardrails: { mode: 'audit' },
        plugins: [
          { id: 'provon.guard.tool-call-denylist', config: { rules: [] } },
          { id: 'provon.guard.injection', enabled: false, priority: 5 },
        ],
      }),
    ).toEqual({
      config: { mode: 'audit' },
      rules: [
        { id: 'provon.guard.tool-call-denylist', enabled: true, config: { rules: [] } },
        { id: 'provon.guard.injection', enabled: false, priority: 5 },
      ],
    });
  });

  it('materializes safe defaults for an existing empty document', () => {
    expect(normalizeGatewayToolCheckPolicy({})).toEqual({
      config: { mode: 'enforce' },
      rules: [],
    });
  });
});

describe('createGuardrailToolCheckPolicySource', () => {
  it('normalizes the raw store result on every read', async () => {
    const rawStore = {
      get: vi.fn(async () => ({ guardrails: { mode: 'audit' }, plugins: [] })),
    };
    const source = createGuardrailToolCheckPolicySource(rawStore);

    await expect(source.get({ projectId: 'project_1' })).resolves.toEqual({
      config: { mode: 'audit' },
      rules: [],
    });
    expect(rawStore.get).toHaveBeenCalledWith({ projectId: 'project_1' });
  });

  it('maps a missing raw row to the off policy', async () => {
    const source = createGuardrailToolCheckPolicySource({ get: async () => null });
    await expect(source.get({ projectId: 'project_2' })).resolves.toEqual({
      config: { mode: 'off' },
      rules: [],
    });
  });
});
