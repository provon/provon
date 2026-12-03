import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserStore } from '@provon/auth/users/user-store';
import type { AuthEmailTokenService } from '@provon/auth/email-tokens/service';
import { AuthEmailDeliveryUnavailableError } from '@provon/auth/email-tokens/delivery';
import { AuthService } from './service.js';

describe('AuthService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not return email verification tokens to callers', async () => {
    const service = createService({
      sendEmailVerification: async () => ({
        to: 'user@example.com',
        subject: 'Verify',
        text: 'secret-token',
        url: 'https://app.example/verify-email/secret-token',
        delivery: 'webhook',
      }),
    });

    await expect(
      service.registerPasswordUser({
        email: 'user@example.com',
        name: null,
        password: 'password123',
      }),
    ).resolves.toEqual({ delivery: 'webhook' });
  });

  it('keeps a created account recoverable when initial email delivery fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const service = createService({
      sendEmailVerification: async () => {
        throw new Error('email unavailable');
      },
    });

    await expect(
      service.registerPasswordUser({
        email: 'user@example.com',
        password: 'password123',
      }),
    ).resolves.toEqual({ delivery: 'failed' });
  });

  it('propagates a typed delivery-unavailable error instead of returning a failed-delivery success', async () => {
    const service = createService({
      sendEmailVerification: async () => {
        throw new AuthEmailDeliveryUnavailableError('cloudflare', new Error('binding rejected'));
      },
    });

    await expect(
      service.registerPasswordUser({ email: 'user@example.com', password: 'password123' }),
    ).rejects.toBeInstanceOf(AuthEmailDeliveryUnavailableError);
  });

  it('does not return password reset tokens to callers', async () => {
    const service = createService({
      sendPasswordReset: async () => ({
        to: 'user@example.com',
        subject: 'Reset',
        text: 'secret-token',
        url: 'https://app.example/reset-password/secret-token',
        delivery: 'webhook',
      }),
    });

    await expect(service.sendPasswordReset({ email: 'user@example.com' })).resolves.toEqual({
      delivery: 'hidden',
    });
  });

  it('does not reveal whether a password reset account exists', async () => {
    const service = createService({
      sendPasswordReset: async () => null,
    });

    await expect(service.sendPasswordReset({ email: 'missing@example.com' })).resolves.toEqual({
      delivery: 'hidden',
    });
  });

  it('does not reveal whether an email verification account exists', async () => {
    const service = createService({
      sendEmailVerificationForEmail: async () => null,
    });

    await expect(service.sendEmailVerification({ email: 'missing@example.com' })).resolves.toEqual({
      delivery: 'hidden',
    });
  });
});

function createService(overrides: Partial<AuthEmailTokenService> = {}): AuthService {
  const userStore = {
    async findByEmail() {
      return null;
    },
    async createPasswordUser(input: { email: string; name?: string | null }) {
      return {
        id: 'user_1',
        email: input.email,
        name: input.name ?? null,
        emailVerified: null,
        image: null,
      };
    },
  } as UserStore;

  const emailTokens = {
    verifyEmail: async () => ({ userId: 'user_1', email: 'user@example.com' }),
    sendEmailVerification: async () => ({
      to: 'user@example.com',
      subject: 'Verify',
      text: '',
      url: '',
      delivery: 'noop',
    }),
    sendEmailVerificationForEmail: async () => null,
    sendPasswordReset: async () => null,
    resetPassword: async () => ({ userId: 'user_1', email: 'user@example.com' }),
    ...overrides,
  } satisfies AuthEmailTokenService;

  return new AuthService({ userStore, emailTokens });
}
