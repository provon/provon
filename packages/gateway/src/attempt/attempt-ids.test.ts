import { describe, expect, it } from 'vitest';
import { hashGatewayAttemptSpanId } from './attempt-ids.js';

describe('hashGatewayAttemptSpanId', () => {
  it('reproduces the fixed derived vector for [requestSpanId, index, provider]', () => {
    expect(
      hashGatewayAttemptSpanId({ requestSpanId: 'span-parent-1', index: 0, provider: 'openai' }),
    ).toBe('gwat1b5q810wexky0');
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-parent-1',
        index: 2,
        provider: 'anthropic',
      }),
    ).toBe('gwat00m54zl5xn1xm');
  });

  it('keeps the fixed vector stable for multi-byte provider and span ids', () => {
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-测试',
        index: 1,
        provider: 'anthropic-测试',
      }),
    ).toBe('gwat1mv00a0d955ha');
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin ids', () => {
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-サンプル',
        index: 1,
        provider: 'anthropic-日本語',
      }),
    ).toBe('gwat2rh8ewotxq7ez');
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-대화',
        index: 1,
        provider: 'anthropic-한국어',
      }),
    ).toBe('gwat2uy58g1mi8bst');
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-مرحبا',
        index: 1,
        provider: 'anthropic-عربي',
      }),
    ).toBe('gwat0q5oz118im3r0');
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-café',
        index: 1,
        provider: 'cafétéria-ñ',
      }),
    ).toBe('gwat1cdnnjxtdsqqs');
  });

  it('is deterministic for the same input and renders a fixed-width 13-character digest', () => {
    const input = { requestSpanId: 'span-parent-1', index: 0, provider: 'openai' };
    expect(hashGatewayAttemptSpanId(input)).toBe(hashGatewayAttemptSpanId(input));
    expect(hashGatewayAttemptSpanId(input).slice(4)).toHaveLength(13);
  });

  it('is order-sensitive: changing the index or provider position yields a different id', () => {
    const ordered = hashGatewayAttemptSpanId({
      requestSpanId: 'span-parent-1',
      index: 2,
      provider: 'openai',
    });
    const other = hashGatewayAttemptSpanId({
      requestSpanId: 'span-parent-1',
      index: 0,
      provider: 'openai-2',
    });
    expect(ordered).not.toBe(other);
  });

  it('changes the span id when the index, provider, or request span changes', () => {
    const base = hashGatewayAttemptSpanId({
      requestSpanId: 'span-parent-1',
      index: 0,
      provider: 'openai',
    });
    expect(
      hashGatewayAttemptSpanId({ requestSpanId: 'span-parent-1', index: 1, provider: 'openai' }),
    ).not.toBe(base);
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-parent-1',
        index: 0,
        provider: 'gemini',
      }),
    ).not.toBe(base);
    expect(
      hashGatewayAttemptSpanId({ requestSpanId: 'span-other', index: 0, provider: 'openai' }),
    ).not.toBe(base);
  });
});
