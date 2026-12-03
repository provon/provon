import { describe, expect, it } from 'vitest';
import { semanticGuardrailDecision } from './policy-check.js';

describe('semanticGuardrailDecision', () => {
  const base = {
    record: {
      policyId: 'pol-1',
      reasonCode: 'semantic_flagged' as const,
      bytes: 100,
      durationMs: 5,
    },
    direction: 'output' as const,
    policyId: 'pol-1',
  };
  it('enforce+block → action block', () => {
    const d = semanticGuardrailDecision({ ...base, configuredAction: 'block', mode: 'enforce' });
    expect(d.action).toBe('block');
    expect(d.wouldAction).toBeUndefined();
  });
  it('audit+block → action audit, wouldAction block', () => {
    const d = semanticGuardrailDecision({ ...base, configuredAction: 'block', mode: 'audit' });
    expect(d.action).toBe('audit');
    expect(d.wouldAction).toBe('block');
  });
  it('audit+audit → action audit, no wouldAction', () => {
    const d = semanticGuardrailDecision({ ...base, configuredAction: 'audit', mode: 'audit' });
    expect(d.action).toBe('audit');
    expect(d.wouldAction).toBeUndefined();
  });
  it('evidence carries only bounded keys', () => {
    const d = semanticGuardrailDecision({ ...base, configuredAction: 'block', mode: 'enforce' });
    expect(d.evidence).toEqual({
      'provon.guard.semantic.reason': 'semantic_flagged',
      'provon.guard.semantic.bytes': 100,
      'provon.guard.semantic.duration_ms': 5,
    });
  });
  it('includes context.omitted/truncated only when >0', () => {
    const d = semanticGuardrailDecision({
      ...base,
      configuredAction: 'block',
      mode: 'enforce',
      contextAssembly: { omittedItems: 3, truncatedItems: 1 },
    });
    expect(d.evidence?.['provon.guard.semantic.context.omitted']).toBe(3);
    expect(d.evidence?.['provon.guard.semantic.context.truncated']).toBe(1);
  });
  it('omits context.* when counts are 0', () => {
    const d = semanticGuardrailDecision({
      ...base,
      configuredAction: 'block',
      mode: 'enforce',
      contextAssembly: { omittedItems: 0, truncatedItems: 0 },
    });
    expect(d.evidence?.['provon.guard.semantic.context.omitted']).toBeUndefined();
    expect(d.evidence?.['provon.guard.semantic.context.truncated']).toBeUndefined();
  });
});
