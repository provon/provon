import { describe, expect, it } from 'vitest';
import { semanticGuardrailEnforced } from './enforcement.js';
import type { GuardrailRule } from './types.js';
describe('semanticGuardrailEnforced', () => {
  const plugin = (policies: unknown[]): GuardrailRule =>
    ({ id: 'provon.guard.semantic', enabled: true, config: { policies } }) as GuardrailRule;

  it('is true only under enforce with a block-action policy', () => {
    const block = plugin([{ id: 'p', action: 'block' }]);
    expect(semanticGuardrailEnforced({ plugins: [block], guardrailsMode: 'enforce' })).toBe(true);
    expect(semanticGuardrailEnforced({ plugins: [block], guardrailsMode: 'audit' })).toBe(false);
    expect(
      semanticGuardrailEnforced({
        plugins: [plugin([{ id: 'p', action: 'audit' }])],
        guardrailsMode: 'enforce',
      }),
    ).toBe(false);
  });
});
