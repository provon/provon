import { createAuthUserId, type UserStore } from '@provon/auth/users/user-store';
import { assertStrongEnoughPassword, hashPassword } from '@provon/auth/credentials/password';
import type { AuthEmailTokenService } from '@provon/auth/email-tokens/service';
import { AuthEmailDeliveryUnavailableError } from '@provon/auth/email-tokens/delivery';

export interface AuthServiceOptions {
  userStore: UserStore;
  emailTokens: AuthEmailTokenService;
}

export class AuthService {
  private readonly userStore: UserStore;
  private readonly emailTokens: AuthEmailTokenService;

  constructor(options: AuthServiceOptions) {
    this.userStore = options.userStore;
    this.emailTokens = options.emailTokens;
  }

  verifyEmail(token: string) {
    return this.emailTokens.verifyEmail(token);
  }

  async registerPasswordUser(input: { email: string; name?: string | null; password: unknown }) {
    const password = assertStrongEnoughPassword(input.password);
    const credential = await hashPassword(password);

    const user = await this.userStore.createPasswordUser({
      id: createAuthUserId(),
      email: input.email,
      name: input.name ?? null,
      passwordHash: credential.passwordHash,
      passwordSalt: credential.passwordSalt,
      passwordIterations: credential.passwordIterations,
    });

    try {
      const delivery = await this.emailTokens.sendEmailVerification({
        userId: user.id,
        email: user.email,
      });
      return { delivery: delivery.delivery };
    } catch (error) {
      // A real delivery-channel failure must surface as 503 instead of a fake
      // `failed` success; unexpected internal errors keep the prior logged fallback.
      if (error instanceof AuthEmailDeliveryUnavailableError) throw error;
      console.error('[auth] initial verification email delivery failed', error);
      return { delivery: 'failed' };
    }
  }

  async sendPasswordReset(input: { email: string }) {
    await this.emailTokens.sendPasswordReset({ email: input.email });
    return { delivery: 'hidden' };
  }

  async sendEmailVerification(input: { email: string }) {
    await this.emailTokens.sendEmailVerificationForEmail({ email: input.email });
    return { delivery: 'hidden' };
  }

  resetPassword(input: { token: string; password: unknown; confirmPassword: unknown }) {
    if (input.password !== input.confirmPassword) throw new Error('Passwords do not match');
    const password = assertStrongEnoughPassword(input.password);
    return this.emailTokens.resetPassword({ token: input.token, password });
  }
}
