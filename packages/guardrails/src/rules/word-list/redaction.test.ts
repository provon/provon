import { describe, expect, it } from 'vitest';
import { collectWordListMatches } from './matches.js';
import type { GuardrailRule } from '../../types.js';
const config = (overrides: Record<string, unknown> = {}): GuardrailRule['config'] => ({
  words: ['contoso', 'secret project'],
  ...overrides,
});

import { redactWordList } from './redaction.js';
describe('redactWordList', () => {
  it('splices the fixed redaction token right to left', () => {
    const text = 'contoso and Contoso again';
    const matches = collectWordListMatches(text, config({ words: ['contoso'] }));
    expect(redactWordList(text, matches)).toBe('[redacted] and [redacted] again');
  });
});
