import { describe, expect, it } from 'vitest';
import { generateWebhookSecret, signWebhookRequest, verifyWebhookSignature } from './signing.js';

describe('webhook signing', () => {
  it('generates a whsec_ prefixed base64 secret', () => {
    const secret = generateWebhookSecret();
    expect(secret.startsWith('whsec_')).toBe(true);
    expect(secret.length).toBeGreaterThan(40);
  });

  it('produces a verifiable Standard Webhooks signature', async () => {
    const secret = generateWebhookSecret();
    const body = JSON.stringify({ hello: 'world' });
    const signatureHeader = await signWebhookRequest({
      secret,
      id: 'whev123',
      timestamp: 1_700_000_000,
      body,
    });
    expect(signatureHeader.startsWith('v1,')).toBe(true);

    await expect(
      verifyWebhookSignature({
        secret,
        id: 'whev123',
        timestamp: 1_700_000_000,
        body,
        signatureHeader,
      }),
    ).resolves.toBe(true);
  });

  it('rejects a tampered body or wrong secret', async () => {
    const secret = generateWebhookSecret();
    const signatureHeader = await signWebhookRequest({
      secret,
      id: 'whev123',
      timestamp: 1_700_000_000,
      body: '{"a":1}',
    });

    await expect(
      verifyWebhookSignature({
        secret,
        id: 'whev123',
        timestamp: 1_700_000_000,
        body: '{"a":2}',
        signatureHeader,
      }),
    ).resolves.toBe(false);

    await expect(
      verifyWebhookSignature({
        secret: generateWebhookSecret(),
        id: 'whev123',
        timestamp: 1_700_000_000,
        body: '{"a":1}',
        signatureHeader,
      }),
    ).resolves.toBe(false);
  });
});
