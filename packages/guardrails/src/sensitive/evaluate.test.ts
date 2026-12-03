import { describe, expect, it } from 'vitest';
import { matchSensitiveContent, matchSensitiveJson } from './evaluate.js';
import { RedactionTokens } from './redaction-tokens.js';
import { createKeyedPseudonymizer } from './pseudonym.js';

describe('structural JSON scanning', () => {
  it('catches PII hidden behind JSON unicode escapes and redacts only the value', async () => {
    // The wire text contains \u0040; JSON.parse hands the scanner a literal @.
    const body = JSON.parse('{"messages":[{"content":"ada\\u0040example.com"}]}') as Record<
      string,
      unknown
    >;
    const match = await matchSensitiveJson(body, 'pii', undefined);
    expect(match).toMatchObject({ category: 'email', metric: 'pii_match_count', value: 1 });
    const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(redacted.messages[0].content).toBe('<EMAIL_ADDRESS_1>');
  });
  it('walks nested arrays and objects and leaves clean bodies untouched', async () => {
    const body = {
      messages: [
        { role: 'user', content: ['reach ada@example.com', 'clean text'] },
        { role: 'system', content: 'no secrets here' },
      ],
      tools: [{ name: 'search' }],
    };
    const match = await matchSensitiveJson(body, 'pii', undefined);
    expect(match?.category).toBe('email');
    const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(redacted.messages[0].content[0]).toBe('reach <EMAIL_ADDRESS_1>');
    expect(redacted.messages[0].content[1]).toBe('clean text');
    expect(redacted.tools).toEqual(body.tools);
    await expect(
      matchSensitiveJson({ messages: [{ content: 'hello world' }] }, 'pii', undefined),
    ).resolves.toBeNull();
  });
  it('respects maxAllowedMatches', async () => {
    const body = { content: 'ada@example.com and grace@example.org' };
    await expect(matchSensitiveJson(body, 'pii', { maxAllowedMatches: 2 })).resolves.toBeNull();
    const match = await matchSensitiveJson(body, 'pii', { maxAllowedMatches: 1 });
    expect(match?.value).toBe(2);
    expect(match?.limit).toBe(1);
  });
});

describe('raw text matching', () => {
  it('splices replacements at match offsets without touching surrounding text', async () => {
    const text = 'contact ada@example.com today';
    const match = await matchSensitiveContent(text, 'pii', undefined);
    expect(match?.replacementBodyText).toBe('contact <EMAIL_ADDRESS_1> today');
  });
});

describe('content redaction thresholds and repetition', () => {
  it('returns no guardrail result at or under maxAllowedMatches', async () => {
    await expect(
      matchSensitiveContent('a@x.io b@y.io', 'pii', { maxAllowedMatches: 2 }),
    ).resolves.toBeNull();
    const over = await matchSensitiveContent('a@x.io b@y.io', 'pii', { maxAllowedMatches: 1 });
    expect(over).toMatchObject({ value: 2, limit: 1 });
    expect(over?.replacementBodyText).toBe('<EMAIL_ADDRESS_1> <EMAIL_ADDRESS_2>');
  });
  it('counts repeated occurrences but redacts each with the same stable token', async () => {
    const match = await matchSensitiveContent(
      'ada@example.com x ada@example.com',
      'pii',
      undefined,
    );
    expect(match?.value).toBe(2);
    expect(match?.replacementBodyText).toBe('<EMAIL_ADDRESS_1> x <EMAIL_ADDRESS_1>');
  });
  it('ignores empty and whitespace-only text', async () => {
    await expect(matchSensitiveContent('', 'pii', undefined)).resolves.toBeNull();
    await expect(matchSensitiveContent('   \n\t ', 'pii', undefined)).resolves.toBeNull();
  });
  it('continues numbering through a shared vault across calls', async () => {
    const vault = new RedactionTokens();
    const first = await matchSensitiveContent('ada@example.com', 'pii', undefined, vault);
    const second = await matchSensitiveContent('grace@example.org', 'pii', undefined, vault);
    expect(first?.replacementBodyText).toBe('<EMAIL_ADDRESS_1>');
    expect(second?.replacementBodyText).toBe('<EMAIL_ADDRESS_2>');
  });
  it('hashes secrets with the same opaque surrogate shape in pseudonymization mode', async () => {
    const replacer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    const secret = await matchSensitiveContent(
      'key sk-abcdefghijklmnopqrstuvwxyz123456',
      'secret',
      { redactionMode: 'pseudonymization' },
      undefined,
      replacer,
    );
    expect(secret?.replacementBodyText).toMatch(/^key hv1\.[A-Za-z0-9_-]{24}$/);
  });
});

describe('JSON redaction semantics', () => {
  it('continues per-category numbering across leaves and reuses one token per value', async () => {
    const body = {
      messages: [
        { role: 'user', content: 'a@x.io and b@y.io' },
        { role: 'assistant', content: 'again a@x.io' },
        { note: 'ssn 123-45-6789' },
      ],
    };
    const match = await matchSensitiveJson(body, 'pii', undefined);
    const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(redacted.messages[0].content).toBe('<EMAIL_ADDRESS_1> and <EMAIL_ADDRESS_2>');
    expect(redacted.messages[1].content).toBe('again <EMAIL_ADDRESS_1>');
    expect(redacted.messages[2].note).toBe('ssn <US_SSN_1>');
  });
  it('rewrites string values but never object keys or non-string primitives', async () => {
    const body = {
      'ada@example.com': 'clean value',
      card: 4242424242424242,
      valid: true,
      missing: null,
      content: 'mail b@y.io',
    };
    const match = await matchSensitiveJson(body, 'pii', undefined);
    const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(redacted['ada@example.com']).toBe('clean value');
    expect(redacted.card).toBe(4242424242424242);
    expect(redacted.valid).toBe(true);
    expect(redacted.missing).toBeNull();
    expect(redacted.content).toBe('mail <EMAIL_ADDRESS_1>');
  });
  it('scans a root-level array body', async () => {
    const match = await matchSensitiveJson(
      ['a@x.io', 'clean', 'b@y.io'] as unknown as Record<string, unknown>,
      'pii',
      undefined,
    );
    expect(JSON.parse(match?.replacementBodyText ?? '[]')).toEqual([
      '<EMAIL_ADDRESS_1>',
      'clean',
      '<EMAIL_ADDRESS_2>',
    ]);
  });
  it('round-trips caller-submitted JSON values through an external vault', async () => {
    const vault = new RedactionTokens();
    const match = await matchSensitiveJson(
      { messages: [{ content: 'hi ada@example.com' }] },
      'pii',
      undefined,
      vault,
    );
    expect(match?.replacementBodyText).toContain('<EMAIL_ADDRESS_1>');
    // The delivery stage can restore the model's echo, while traces keep the token.
    expect(vault.restore('reply <EMAIL_ADDRESS_1> soon')).toBe('reply ada@example.com soon');
  });
  it('decodes full-width cards hidden behind JSON unicode escapes before scanning', async () => {
    // ４２４２－４２４２－４２４２－４２４２ written purely as wire escapes.
    const body = JSON.parse(
      '{"content":"\\uFF14\\uFF12\\uFF14\\uFF12\\uFF0D\\uFF14\\uFF12\\uFF14\\uFF12\\uFF0D\\uFF14\\uFF12\\uFF14\\uFF12\\uFF0D\\uFF14\\uFF12\\uFF14\\uFF12"}',
    ) as Record<string, unknown>;
    const match = await matchSensitiveJson(body, 'pii', undefined);
    expect(match?.category).toBe('credit_card');
    expect(match?.replacementBodyText).toContain('<CREDIT_CARD_1>');
  });
  it('emits keyed-hash surrogates in JSON leaves and never re-flags the echo', async () => {
    const replacer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    const params = { redactionMode: 'pseudonymization' } as const;
    const match = await matchSensitiveJson(
      { messages: [{ content: 'ada@example.com' }] },
      'pii',
      params,
      undefined,
      replacer,
    );
    const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
    expect(redacted.messages[0].content).toMatch(/^hv1\.[A-Za-z0-9_-]{24}$/);
    // A model echo of the opaque surrogate is not a new finding.
    await expect(
      matchSensitiveJson(redacted, 'pii', params, undefined, replacer),
    ).resolves.toBeNull();
  });
});
