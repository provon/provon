import { describe, expect, it } from 'vitest';
import { AuthEmailDeliveryUnavailableError } from '@provon/auth/email-tokens/delivery';
import { CloudflareAuthEmailDelivery } from './email-sender.js';

describe('CloudflareAuthEmailDelivery', () => {
  it('sends transactional auth mail through the native binding', async () => {
    const binding = new FakeSendEmail();
    const delivery = new CloudflareAuthEmailDelivery(binding, 'noreply@example.test');

    await expect(
      delivery.deliver({
        to: 'user@example.com',
        subject: 'Verify your Provon email',
        text: 'Open https://app.example.test/verify-email/token',
        html: '<a href="https://app.example.test/verify-email/token">Verify email</a>',
        url: 'https://app.example.test/verify-email/token',
      }),
    ).resolves.toMatchObject({
      to: 'user@example.com',
      delivery: 'cloudflare',
    });
    expect(binding.messages).toEqual([
      {
        to: 'user@example.com',
        from: { email: 'noreply@example.test', name: 'Provon' },
        subject: 'Verify your Provon email',
        text: 'Open https://app.example.test/verify-email/token',
        html: '<a href="https://app.example.test/verify-email/token">Verify email</a>',
      },
    ]);
  });

  it('raises a delivery-unavailable error instead of reporting success when the binding rejects', async () => {
    const delivery = new CloudflareAuthEmailDelivery(
      new ThrowingSendEmail(),
      'noreply@example.test',
    );

    const error = await delivery
      .deliver({
        to: 'user@example.com',
        subject: 'Verify your Provon email',
        text: 'body',
        url: 'https://app.example.test/verify-email/token',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AuthEmailDeliveryUnavailableError);
    expect((error as AuthEmailDeliveryUnavailableError).channel).toBe('cloudflare');
    expect((error as AuthEmailDeliveryUnavailableError).cause).toBeInstanceOf(Error);
  });
});

class FakeSendEmail implements SendEmail {
  readonly messages: EmailMessageBuilder[] = [];

  send(message: EmailMessage): Promise<EmailSendResult>;
  send(message: EmailMessageBuilder): Promise<EmailSendResult>;
  async send(message: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> {
    if ('subject' in message) this.messages.push(message);
    return { messageId: 'message_1' };
  }
}

class ThrowingSendEmail implements SendEmail {
  send(message: EmailMessage): Promise<EmailSendResult>;
  send(message: EmailMessageBuilder): Promise<EmailSendResult>;
  async send(): Promise<EmailSendResult> {
    throw new Error('PROVON_SEND_EMAIL binding rejected the message');
  }
}
