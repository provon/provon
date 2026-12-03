import {
  AuthEmailDeliveryUnavailableError,
  type AuthEmailDelivery,
  type AuthEmailDeliveryAdapter,
} from '@provon/auth/email-tokens/delivery';

export type CloudflareSendEmailBinding = SendEmail;

export class CloudflareAuthEmailDelivery implements AuthEmailDeliveryAdapter {
  constructor(
    private readonly binding: CloudflareSendEmailBinding,
    private readonly from: string,
  ) {}

  async deliver(email: AuthEmailDelivery) {
    try {
      await this.binding.send({
        to: email.to,
        from: { email: this.from, name: 'Provon' },
        subject: email.subject,
        text: email.text,
        ...(email.html ? { html: email.html } : {}),
      });
    } catch (cause) {
      throw new AuthEmailDeliveryUnavailableError('cloudflare', cause);
    }
    return { ...email, delivery: 'cloudflare' };
  }
}
