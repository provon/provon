import { describe, expect, it } from 'vitest';
import { normalizedBaseUrl } from './base-url.js';
describe('normalizedBaseUrl', () => {
  it('blocks private integration hosts unless the runtime explicitly allows them', () => {
    expect(() => normalizedBaseUrl('https://127.0.0.1')).toThrow('public hostname');
    expect(() => normalizedBaseUrl('https://gitlab.internal')).toThrow('public hostname');
    expect(normalizedBaseUrl('https://gitlab.internal', true)).toBe('https://gitlab.internal');
  });
});
