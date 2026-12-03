import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthEmailTokenService } from './service.js';
import type { AuthEmailDelivery, AuthEmailOptions } from './delivery.js';
import type { AuthEmailTokenRepository } from './repository.js';
import type { UserStore } from '../users/user-store.js';

const renderer: NonNullable<AuthEmailOptions['renderer']> = {
  render(input) {
    return `<html>${input.purpose} ${input.heading} ${input.url}</html>`;
  },
};

describe('createAuthEmailTokenService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses configured appUrl for auth email links and renders html', async () => {
    const deliveries: AuthEmailDelivery[] = [];
    const service = createAuthEmailTokenService({
      emailTokens: createEmailTokenRepository(),
      userStore: createUserStore(),
      getOptions: () => {
        return {
          appUrl: 'https://app.example',
          renderer,
          delivery: {
            async deliver(email) {
              deliveries.push(email);
              return { ...email, delivery: 'test' };
            },
          },
        };
      },
    });

    await service.sendPasswordReset({ email: 'user@example.com' });
    await service.sendEmailVerification({
      userId: 'user_1',
      email: 'user@example.com',
    });

    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]!.url).toMatch(/^https:\/\/app\.example\/reset-password\//);
    expect(deliveries[1]!.url).toMatch(/^https:\/\/app\.example\/verify-email\//);
    expect(deliveries[0]!.html).toContain(deliveries[0]!.url);
    expect(deliveries[1]!.html).toContain(deliveries[1]!.url);
  });

  it('resends verification only for an unverified account outside the cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(20 * 60 * 1_000);
    const deliveries: AuthEmailDelivery[] = [];
    const service = createAuthEmailTokenService({
      emailTokens: createEmailTokenRepository(),
      userStore: createUserStore(),
      getOptions: () => ({
        appUrl: 'https://app.example',
        renderer,
        delivery: {
          async deliver(email) {
            deliveries.push(email);
            return { ...email, delivery: 'test' };
          },
        },
      }),
    });

    await expect(
      service.sendEmailVerificationForEmail({ email: 'user@example.com' }),
    ).resolves.toMatchObject({ delivery: 'test' });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.url).toMatch(/^https:\/\/app\.example\/verify-email\//);
  });

  it('suppresses verification resend for missing, verified, or recently mailed accounts', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(20 * 60 * 1_000);
    const deliveries: AuthEmailDelivery[] = [];
    const service = createAuthEmailTokenService({
      emailTokens: createEmailTokenRepository({
        findRecentToken: async () => ({
          userId: 'user_1',
          email: 'recent@example.com',
          expiresAt: Date.now() + 1_000,
          createdAt: Date.now() - 1_000,
        }),
      }),
      userStore: createUserStore({
        findByEmail: async (email) => {
          if (email === 'missing@example.com') return null;
          return {
            id: 'user_1',
            email,
            name: null,
            emailVerified: email === 'verified@example.com' ? 1 : null,
          };
        },
      }),
      getOptions: () => ({
        renderer,
        delivery: {
          async deliver(email) {
            deliveries.push(email);
            return { ...email, delivery: 'test' };
          },
        },
      }),
    });

    await expect(
      service.sendEmailVerificationForEmail({ email: 'missing@example.com' }),
    ).resolves.toBeNull();
    await expect(
      service.sendEmailVerificationForEmail({ email: 'verified@example.com' }),
    ).resolves.toBeNull();
    await expect(
      service.sendEmailVerificationForEmail({ email: 'recent@example.com' }),
    ).resolves.toBeNull();
    expect(deliveries).toEqual([]);
  });

  it('suppresses duplicate password reset delivery while a recent token is active', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000);

    const calls: string[] = [];
    const deliveries: AuthEmailDelivery[] = [];
    const service = createAuthEmailTokenService({
      emailTokens: createEmailTokenRepository({
        createToken: async () => {
          calls.push('createToken');
        },
        findRecentToken: async () => ({
          userId: 'user_1',
          email: 'user@example.com',
          expiresAt: 3_000,
          createdAt: 1_500,
        }),
      }),
      userStore: createUserStore(),
      getOptions: () => ({
        renderer,
        delivery: {
          async deliver(email) {
            deliveries.push(email);
            return { ...email, delivery: 'test' };
          },
        },
      }),
    });

    await expect(service.sendPasswordReset({ email: 'user@example.com' })).resolves.toBeNull();
    expect(calls).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  it('delegates password reset to the command', async () => {
    const execute = vi.fn(async () => ({ userId: 'user_1', email: 'user@example.com' }));
    const service = createAuthEmailTokenService({
      passwordResetCommand: { execute },
    });

    await expect(
      service.resetPassword({ token: 'reset-token', password: 'new-password-123' }),
    ).resolves.toEqual({ userId: 'user_1', email: 'user@example.com' });

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({
      tokenHash: expect.any(String),
      passwordHash: expect.any(String),
      passwordSalt: expect.any(String),
      passwordIterations: expect.any(Number),
      now: expect.any(Number),
      // The domain — not the adapter — decides that completing a reset verifies
      // the email and revokes access issued beforehand.
      effects: { markEmailVerified: true, invalidateAccessIssuedBefore: expect.any(Number) },
    });
  });

  it('revokes access issued before the reset instant', async () => {
    const execute = vi.fn(async () => ({ userId: 'user_1', email: 'user@example.com' }));
    const service = createAuthEmailTokenService({
      passwordResetCommand: { execute },
    });

    const before = Date.now();
    await service.resetPassword({ token: 'reset-token', password: 'new-password-123' });
    const after = Date.now();

    const call = execute.mock.calls[0]?.[0] as unknown as {
      now: number;
      effects: { invalidateAccessIssuedBefore: number | null };
    };
    expect(call.effects.invalidateAccessIssuedBefore).toBe(call.now);
    expect(call.effects.invalidateAccessIssuedBefore).toBeGreaterThanOrEqual(before);
    expect(call.effects.invalidateAccessIssuedBefore).toBeLessThanOrEqual(after);
  });

  it('delegates email verification to the command', async () => {
    const execute = vi.fn(async () => ({ userId: 'user_1', email: 'user@example.com' }));
    const service = createAuthEmailTokenService({
      emailVerificationCommand: { execute },
    });

    await expect(service.verifyEmail('verify-token')).resolves.toEqual({
      userId: 'user_1',
      email: 'user@example.com',
    });

    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith({
      tokenHash: expect.any(String),
      now: expect.any(Number),
    });
  });

  it.each([
    ['email verification', 'email_verification'] as const,
    ['password reset', 'password_reset'] as const,
  ])('revokes the created %s token when delivery fails', async (_label, purpose) => {
    const deliveryError = new Error('delivery failed');
    const revokeToken = vi.fn(async () => undefined);
    const emailTokens = createEmailTokenRepository({ revokeToken });
    const service = createAuthEmailTokenService({
      emailTokens,
      userStore: createUserStore(),
      getOptions: () => ({
        renderer,
        delivery: {
          async deliver() {
            throw deliveryError;
          },
        },
      }),
    });

    const delivery =
      purpose === 'email_verification'
        ? service.sendEmailVerification({
            userId: 'user_1',
            email: 'user@example.com',
          })
        : service.sendPasswordReset({ email: 'user@example.com' });

    await expect(delivery).rejects.toBe(deliveryError);
    expect(revokeToken).toHaveBeenCalledOnce();
    expect(revokeToken).toHaveBeenCalledWith({
      purpose,
      tokenHash: expect.any(String),
    });
  });
});

function createEmailTokenRepository(
  overrides: Partial<AuthEmailTokenRepository> = {},
): AuthEmailTokenRepository {
  return {
    createToken: async () => undefined,
    findRecentToken: async () => null,
    revokeToken: async () => undefined,
    ...overrides,
  };
}

function createUserStore(overrides: Partial<UserStore> = {}): UserStore {
  return {
    findByEmail: async () => ({
      id: 'user_1',
      email: 'user@example.com',
      name: null,
      emailVerified: null,
    }),
    createPasswordUser: async () => ({
      id: 'user_1',
      email: 'user@example.com',
      name: null,
      emailVerified: null,
    }),
    ...overrides,
  };
}
