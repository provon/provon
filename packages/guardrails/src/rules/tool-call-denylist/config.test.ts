import { describe, expect, it } from 'vitest';
import { parseToolCallDenylistRules } from './config.js';
describe('tool call denylist configuration', () => {
  it('has no built-in deny conditions', () =>
    expect(parseToolCallDenylistRules(undefined)).toEqual([]));
  it.each([
    { rules: 'wrong' },
    { rules: null },
    { rulesJson: 3 },
    { rules: [{ tool: 'lookup', field: {} }] },
    { rules: [{ tool: 'lookup', field: 'arguments.' }] },
    { rulesJson: '[broken' },
    { rules: [{}] },
    { rules: [{ tool: 'lookup', op: 'misspelled' }] },
    { rules: [{ tool: 'lookup', field: 'project' }] },
    { rules: [{ tool: 'lookup', field: '__proto__.project', value: 'x' }] },
    { rules: [{ tool: 'lookup', op: 'none_of', value: [] }] },
    {
      rules: [
        { id: 'same', tool: 'a' },
        { id: 'same', tool: 'b' },
      ],
    },
  ])('rejects invalid deny conditions %# instead of silently dropping them', (params) =>
    expect(() => parseToolCallDenylistRules(params)).toThrow(),
  );
  it('supports whole-tool, field and set conditions', () => {
    expect(
      parseToolCallDenylistRules({
        rules: [
          { toolPattern: 'write_*' },
          { tool: 'lookup', field: 'arguments.project', op: 'none_of', value: ['p'] },
        ],
      }),
    ).toMatchObject([
      { argumentPath: null, operator: 'exists' },
      { argumentPath: 'project', operator: 'none_of' },
    ]);
  });
});
