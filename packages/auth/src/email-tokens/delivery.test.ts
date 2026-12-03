import { describe, expect, it } from 'vitest';
import { AuthEmailDeliveryUnavailableError } from './delivery.js';

describe('AuthEmailDeliveryUnavailableError', () => {
  it('carries a 503 delivery-unavailable code, the channel and the wrapped cause', () => {
    const cause = new Error('network down');
    const error = new AuthEmailDeliveryUnavailableError('webhook', cause);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AuthEmailDeliveryUnavailableError');
    expect(error.code).toBe('EMAIL_DELIVERY_UNAVAILABLE');
    expect(error.httpStatus).toBe(503);
    expect(error.channel).toBe('webhook');
    expect(error.cause).toBe(cause);
    expect(error.message).toContain('webhook');
  });

  it('records the Cloudflare PROVON_SEND_EMAIL channel distinctly from the webhook channel', () => {
    const error = new AuthEmailDeliveryUnavailableError(
      'cloudflare',
      new Error('binding rejected'),
    );

    expect(error.channel).toBe('cloudflare');
    expect(error.httpStatus).toBe(503);
  });
});
