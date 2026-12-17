import { describe, expect, it } from 'vitest';
import { semanticGuardrailEnforced } from './enforcement.js';
import type { GuardrailRule } from '../../types.js';
describe('semanticGuardrailEnforced', () => {
  const plugin = (policies: unknown[]): GuardrailRule =>
    ({ id: 'provon.guard.semantic', enabled: true, config: { policies } }) as GuardrailRule;

  it('is true when an enabled block-action policy exists (production posture is enforce)', () => {
    const block = plugin([{ id: 'p', action: 'block' }]);
    expect(semanticGuardrailEnforced({ plugins: [block] })).toBe(true);
    expect(semanticGuardrailEnforced({ plugins: [plugin([{ id: 'p', action: 'audit' }])] })).toBe(
      false,
    );
    expect(semanticGuardrailEnforced({ plugins: [] })).toBe(false);
    expect(
      semanticGuardrailEnforced({
        plugins: [{ ...block, enabled: false }],
      }),
    ).toBe(false);
  });
});
