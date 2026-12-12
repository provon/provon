import {
  AuthEmailDeliveryUnavailableError,
  type AuthEmailDelivery,
  type AuthEmailDeliveryAdapter,
} from '@provon/auth/email-tokens/delivery';

export function createApiEmailDelivery(webhookUrl?: string): AuthEmailDeliveryAdapter {
  if (webhookUrl) return new ApiWebhookEmailDelivery(webhookUrl);
  return new ApiLoggedEmailDelivery();
}

class ApiWebhookEmailDelivery implements AuthEmailDeliveryAdapter {
  constructor(private readonly webhookUrl: string) {}

  async deliver(email: AuthEmailDelivery) {
    let response: Response;
    try {
      response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(email),
      });
    } catch (cause) {
      throw new AuthEmailDeliveryUnavailableError('webhook', cause);
    }
    if (!response.ok) {
      throw new AuthEmailDeliveryUnavailableError(
        'webhook',
        new Error(`Email webhook failed with status ${response.status}`),
      );
    }
    return { ...email, delivery: 'webhook' };
  }
}

class ApiLoggedEmailDelivery implements AuthEmailDeliveryAdapter {
  async deliver(email: AuthEmailDelivery) {
    // The local/no-channel transport is the development inbox: the Workbench
    // tells users the verification link is logged to the server console, so the
    // link itself must be printed, not only the subject.
    console.info(`[Provon auth email] ${email.subject} for ${email.to}`);
    if (email.url) {
      console.info(`[Provon auth email] link: ${email.url}`);
    }
    return { ...email, delivery: 'logged' };
  }
}
