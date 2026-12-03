import { describe, expect, it } from 'vitest';
import { assertWordListParams } from './config.js';
describe('assertWordListParams', () => {
  it('requires a non-empty words array', () => {
    expect(() => assertWordListParams(undefined)).toThrow(/non-empty params.words/);
    expect(() => assertWordListParams({ words: [] })).toThrow(/non-empty params.words/);
    expect(() => assertWordListParams({ words: ['ok'] })).not.toThrow();
  });

  it('rejects edit distances outside 0–2', () => {
    expect(() => assertWordListParams({ words: ['ok'], maxEditDistance: 3 })).toThrow(
      /maxEditDistance/,
    );
    expect(() => assertWordListParams({ words: ['ok'], maxEditDistance: 1.5 })).toThrow(
      /maxEditDistance/,
    );
    expect(() => assertWordListParams({ words: ['ok'], maxEditDistance: 0 })).not.toThrow();
  });
});
