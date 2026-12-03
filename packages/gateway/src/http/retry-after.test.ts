import { describe, expect, it } from 'vitest';
import { parseRetryAfterMs } from './retry-after.js';

describe('Gateway Retry-After parsing', () => {
  it('uses provider millisecond retry headers before Retry-After', () => {
    expect(
      parseRetryAfterMs(
        new Headers({
          'retry-after': '3',
          'retry-after-ms': '1250',
        }),
      ),
    ).toBe(1250);

    expect(parseRetryAfterMs(new Headers({ 'x-ms-retry-after-ms': '750' }))).toBe(750);
  });

  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '3' }), 1_000)).toBe(3_000);
    expect(
      parseRetryAfterMs(new Headers({ 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }), 0),
    ).toBe(Date.parse('Wed, 21 Oct 2015 07:28:00 GMT'));
  });

  it('ignores invalid or missing headers', () => {
    expect(parseRetryAfterMs(new Headers({ 'retry-after': 'later' }), 1_000)).toBeNull();
    expect(parseRetryAfterMs(new Headers())).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();
  });
});
