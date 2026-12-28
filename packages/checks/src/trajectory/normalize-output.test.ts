import { describe, expect, it } from 'vitest';
import { flattenResult, normalizeResultText, resultFingerprint } from './normalize-output.js';

describe('adapter result normalization', () => {
  it('strips leaked think blocks and meta prefixes', () => {
    const raw =
      '<think>let me reason about this</think>\n[meta] running the query\nDone: results found';
    // The think block is removed and the meta marker stripped; the substantive
    // result line survives.
    expect(normalizeResultText(raw)).toBe('running the query\nDone: results found');
  });

  it('drops shell warning lines while keeping the real payload', () => {
    const raw =
      'npm warn deprecated old-package@1.2.3\nBuild completed in 2s\n(node:1234) Warning: something';
    expect(normalizeResultText(raw)).toBe('Build completed in 2s');
  });

  it('flattens nested object results', () => {
    expect(flattenResult({ output: { stdout: 'ok payload' } })).toContain('ok payload');
    expect(normalizeResultText({ result: '  spaced  out  ' })).toBe('spaced  out');
  });

  it('returns null for an inert/empty result', () => {
    expect(normalizeResultText('')).toBeNull();
    expect(normalizeResultText('no output')).toBeNull();
    expect(normalizeResultText({})).toBeNull();
    expect(normalizeResultText('WARNING: deprecated\n')).toBeNull();
  });

  it('produces a near-duplicate fingerprint insensitive to case/punctuation/warnings', () => {
    const a = resultFingerprint('Build completed in 2s!');
    const b = resultFingerprint('build completed in 2s');
    expect(a).toBe(b);
    expect(a).toBe('build completed in 2s');
  });
});
