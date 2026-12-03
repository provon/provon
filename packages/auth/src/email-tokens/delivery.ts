export interface AuthEmailDelivery {
  to: string;
  subject: string;
  text: string;
  html?: string;
  url: string;
}

export interface AuthEmailDeliveryResult extends AuthEmailDelivery {
  delivery: string;
}

/**
 * Raised when a configured delivery channel cannot deliver the message (binding
 * rejection, non-2xx webhook response, or network failure). Routes project this as
 * 503 instead of returning a fake success or a generic 500.
 */
export class AuthEmailDeliveryUnavailableError extends Error {
  readonly code = 'EMAIL_DELIVERY_UNAVAILABLE';
  readonly httpStatus = 503;
  readonly channel: string;

  constructor(channel: string, cause: unknown) {
    super(`Authentication email delivery channel "${channel}" is unavailable.`, { cause });
    this.name = 'AuthEmailDeliveryUnavailableError';
    this.channel = channel;
  }
}

export interface AuthEmailDeliveryAdapter {
  deliver(email: AuthEmailDelivery): Promise<AuthEmailDeliveryResult>;
}

export interface AuthEmailRenderer {
  render(input: {
    purpose: 'email_verification' | 'password_reset';
    heading: string;
    body: string;
    email?: string;
    action: string;
    url: string;
    expires: string;
    appUrl: string;
  }): string;
}

export interface AuthEmailOptions {
  appUrl?: string;
  delivery?: AuthEmailDeliveryAdapter;
  renderer?: AuthEmailRenderer;
}
