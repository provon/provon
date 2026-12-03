import { describe, expect, it } from 'vitest';
import { maskSensitiveValue } from './masking.js';
import { collectSensitiveMatches } from './matches.js';
import { matchSensitiveContent, matchSensitiveJson } from './evaluate.js';

describe('maskSensitiveValue', () => {
  it('keeps the first local-part character and full domain for emails', () => {
    expect(maskSensitiveValue('email', 'ada@example.com')).toBe('a***@example.com');
    expect(maskSensitiveValue('email', 'zhang.san@例子.中国')).toBe('z***@例子.中国');
  });

  it('keeps only the last four card digits and preserves the masked length', () => {
    expect(maskSensitiveValue('credit_card', '4242 4242 4242 4242')).toBe('************4242');
    // Full-width input is NFKC-normalised before masking.
    expect(maskSensitiveValue('credit_card', '４２４２４２４２４２４２４２４２')).toBe(
      '************4242',
    );
    // A 15-digit Amex PAN: 11 stars + the last 4 digits.
    expect(maskSensitiveValue('credit_card', '3782 822463 10005')).toBe('***********0005');
  });

  it('keeps only the last four SSN digits', () => {
    expect(maskSensitiveValue('ssn', '123-45-6789')).toBe('***-**-6789');
    expect(maskSensitiveValue('ssn', '１２３－４５－６７８９')).toBe('***-**-6789');
  });

  it('keeps the first IPv4 octet only', () => {
    expect(maskSensitiveValue('ipv4', '10.0.12.200')).toBe('10.*.*.*');
    expect(maskSensitiveValue('ipv4', '192.168.1.1')).toBe('192.*.*.*');
  });

  it('keeps only the last four digits of phone numbers and IBANs', () => {
    expect(maskSensitiveValue('phone_number', '+1 415-555-0132')).toBe('*******0132');
    expect(maskSensitiveValue('phone_number', '４１５-５５５-０１３２')).toBe('******0132');
    expect(maskSensitiveValue('iban', 'DE89370400440532013000')).toBe('******************3000');
  });

  it('uses the fixed secret mask for opt-in URL and every secret category', () => {
    expect(maskSensitiveValue('url', 'https://internal.example.com/secret')).toBe('********');
    for (const category of ['openai_api_key', 'aws_access_key', 'jwt', 'private_key']) {
      expect(maskSensitiveValue(category, 'x'.repeat(128))).toBe('********');
    }
  });

  it('emits one fixed-width mask for every secret category', () => {
    for (const category of ['openai_api_key', 'aws_access_key', 'jwt', 'private_key']) {
      expect(maskSensitiveValue(category, 'x'.repeat(128))).toBe('********');
    }
  });
});

describe('masking redaction mode', () => {
  it('masks raw text matches while keeping prose intact', async () => {
    const match = await matchSensitiveContent(
      'contact ada@example.com using 4242 4242 4242 4242',
      'pii',
      { redactionMode: 'masking' },
    );
    expect(match?.replacementBodyText).toBe('contact a***@example.com using ************4242');
  });

  it('masks every category in JSON leaves with per-category masks', async () => {
    const match = await matchSensitiveJson(
      { messages: [{ content: 'ssn 123-45-6789 at 10.0.0.1' }] },
      'pii',
      { redactionMode: 'masking' },
    );
    const body = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(body.messages[0].content).toBe('ssn ***-**-6789 at 10.*.*.*');
  });

  it('masks secrets with the fixed-width secret mask', async () => {
    const match = await matchSensitiveContent('key sk-abcdefghijklmnopqrstuvwxyz123456', 'secret', {
      redactionMode: 'masking',
    });
    expect(match?.replacementBodyText).toBe('key ********');
  });

  it('produces output that the detectors never re-flag', () => {
    const masked = [
      maskSensitiveValue('email', 'ada@example.com'),
      maskSensitiveValue('credit_card', '4242 4242 4242 4242'),
      maskSensitiveValue('ssn', '123-45-6789'),
      maskSensitiveValue('ipv4', '10.0.0.1'),
    ];
    for (const text of masked) {
      expect(collectSensitiveMatches(text, 'pii', { redactionMode: 'masking' }), text).toEqual([]);
    }
  });

  it('is deterministic: the same value always yields the same mask', async () => {
    const params = { redactionMode: 'masking' } as const;
    const first = await matchSensitiveContent('ada@example.com', 'pii', params);
    const second = await matchSensitiveContent('ada@example.com', 'pii', params);
    expect(first?.replacementBodyText).toBe(second?.replacementBodyText);
  });
});
