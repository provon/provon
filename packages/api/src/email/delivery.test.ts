import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiEmailDelivery } from './delivery.js';

const sample = {
  to: 'user@example.test',
  subject: 'Verify your Provon email',
  text: 'body',
  url: 'https://app.example.test/verify-email/token',
};

describe('createApiEmailDelivery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the logged sender as the development/no-channel default only', async () => {
    const delivery = createApiEmailDelivery();
    const result = await delivery.deliver(sample);
    expect(result.delivery).toBe('logged');
  });

  it('logs the action link so local sign-up can be completed from the console', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const delivery = createApiEmailDelivery();
      await delivery.deliver(sample);
      const output = info.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(output).toContain(sample.url);
    } finally {
      info.mockRestore();
    }
  });

  it('raises EMAIL_DELIVERY_UNAVAILABLE on a non-2xx webhook response instead of a fake success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    );
    const delivery = createApiEmailDelivery('https://mail.example.test/auth-webhook');

    const error = await delivery.deliver(sample).catch((caught: unknown) => caught);

    expect((error as { code: string }).code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
    expect((error as { channel: string }).channel).toBe('webhook');
    expect((error as { httpStatus: number }).httpStatus).toBe(503);
  });

  it('raises EMAIL_DELIVERY_UNAVAILABLE when the webhook request cannot be sent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const delivery = createApiEmailDelivery('https://mail.example.test/auth-webhook');

    const error = await delivery.deliver(sample).catch((caught: unknown) => caught);

    expect((error as { code: string }).code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
    expect((error as { channel: string }).channel).toBe('webhook');
  });

  it('resolves delivery=webhook on a successful webhook response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { status: 202 })),
    );
    const delivery = createApiEmailDelivery('https://mail.example.test/auth-webhook');

    await expect(delivery.deliver(sample)).resolves.toMatchObject({ delivery: 'webhook' });
  });
});
