import { describe, expect, it } from 'vitest';
import { buildUrlRe, freshUrlRe, URL_RE } from './reference-syntax.js';

/**
 * The URL factory replaces a handful of hand-written URL regexes that
 * drifted apart (protocol set, stop characters, trailing-dot handling). These
 * tests lock the default regex and the two ways detectors customize it.
 */
describe('buildUrlRe', () => {
  it('default matches http/https/ftp and strips a trailing sentence period', () => {
    expect('see https://example.com/a here'.match(URL_RE)?.[0]).toBe('https://example.com/a');
    expect('use ftp://files.example.com/x done'.match(URL_RE)?.[0]).toBe(
      'ftp://files.example.com/x',
    );
    expect('go to https://a.com/path.'.match(URL_RE)?.[0]).toBe('https://a.com/path');
  });

  it('freshUrlRe is an independent instance (no lastIndex pollution)', () => {
    const first = freshUrlRe();
    first.lastIndex = 99;
    const second = freshUrlRe();
    expect(second.lastIndex).toBe(0);
  });

  it('goal/goal-style use restricts to http/https and stops at `)`', () => {
    const goal = buildUrlRe({ protocols: ['http', 'https'], extraStopChars: [')'] });
    expect('visit (https://example.com/foo) ok'.match(goal)?.[0]).toBe('https://example.com/foo');
    // ftp is excluded by the narrower protocol set.
    expect('ftp://files.example.com/x'.match(goal)).toBeNull();
  });
});
