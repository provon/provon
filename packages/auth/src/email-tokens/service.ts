import { randomBase64Url } from '@provon/auth/crypto/material';
import { sha256Base64Url } from '@provon/auth/crypto/material';
import type { AuthEmailDelivery, AuthEmailDeliveryResult, AuthEmailOptions } from './delivery.js';
import {
  createEmailTokenRecordId,
  type AuthEmailTokenPurpose,
  type AuthEmailTokenRepository,
} from './repository.js';
import type { EmailVerificationCommand } from './email-verification-command.js';
import type { PasswordResetCommand, PasswordResetEffects } from './password-reset-command.js';
import type { UserStore } from '../users/user-store.js';
import { hashPassword } from '../credentials/password.js';
import { verifyEmailPath, resetPasswordPath, normalizeBaseUrl } from '../paths.js';

const EMAIL_VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 10 * 60 * 1000;
const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const PASSWORD_RESET_RESEND_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * Completing a reset proves control of the mailbox, so it verifies the email;
 * and it changes a credential, so it revokes access issued beforehand.
 */
const PASSWORD_RESET_EFFECTS = (now: number): PasswordResetEffects => ({
  markEmailVerified: true,
  invalidateAccessIssuedBefore: now,
});

export interface AuthEmailTokenService {
  verifyEmail(token: string): Promise<{ userId: string; email: string }>;
  sendEmailVerification(input: { userId: string; email: string }): Promise<AuthEmailDeliveryResult>;
  sendEmailVerificationForEmail(input: { email: string }): Promise<AuthEmailDeliveryResult | null>;
  sendPasswordReset(input: { email: string }): Promise<AuthEmailDeliveryResult | null>;
  resetPassword(input: {
    token: string;
    password: string;
  }): Promise<{ userId: string; email: string }>;
}

export interface AuthEmailTokenServiceOptions {
  emailTokens: AuthEmailTokenRepository;
  userStore: UserStore;
  emailVerificationCommand: EmailVerificationCommand;
  passwordResetCommand: PasswordResetCommand;
  getOptions?: () => AuthEmailOptions;
}

export function createAuthEmailTokenService(
  options: AuthEmailTokenServiceOptions,
): AuthEmailTokenService {
  const getOptions = options.getOptions ?? (() => ({}));
  return {
    verifyEmail: (token) => verifyEmailWithToken(options.emailVerificationCommand, token),
    sendEmailVerification: (input) => sendEmailVerification(options, input, getOptions()),
    sendEmailVerificationForEmail: (input) =>
      sendEmailVerificationForEmail(options, input, getOptions()),
    sendPasswordReset: (input) => sendPasswordResetEmail(options, input, getOptions()),
    resetPassword: (input) => resetPasswordWithToken(options.passwordResetCommand, input),
  };
}

interface CreatedAuthEmailToken {
  token: string;
  tokenHash: string;
  expiresAt: number;
}

async function verifyEmailWithToken(
  command: EmailVerificationCommand,
  token: string,
): Promise<{ userId: string; email: string }> {
  const now = Date.now();
  const tokenHash = await hashAuthEmailToken(token);
  return command.execute({ tokenHash, now });
}

async function resetPasswordWithToken(
  command: PasswordResetCommand,
  input: { token: string; password: string },
): Promise<{ userId: string; email: string }> {
  const now = Date.now();
  const tokenHash = await hashAuthEmailToken(input.token);
  const credential = await hashPassword(input.password);

  return command.execute({
    tokenHash,
    passwordHash: credential.passwordHash,
    passwordSalt: credential.passwordSalt,
    passwordIterations: credential.passwordIterations,
    now,
    effects: PASSWORD_RESET_EFFECTS(now),
  });
}

async function sendEmailVerification(
  deps: Pick<AuthEmailTokenServiceOptions, 'emailTokens' | 'userStore'>,
  input: { userId: string; email: string },
  options: AuthEmailOptions = {},
): Promise<AuthEmailDeliveryResult> {
  const created = await createEmailVerificationToken(deps.emailTokens, input);
  const baseUrl = normalizeBaseUrl(options.appUrl);
  const url = `${baseUrl}${verifyEmailPath(created.token)}`;
  try {
    return await sendAuthEmail(
      {
        to: input.email,
        subject: '[Provon] Please verify your email address.',
        text: `Almost done! To secure your Provon account, verify your email address (${input.email}) by opening this link within 24 hours: ${url}`,
        url,
      },
      buildEmailHtml(options.renderer, {
        purpose: 'email_verification',
        heading: 'Almost done!',
        body: 'To secure your Provon account, verify your email address:',
        email: input.email,
        action: 'Verify email address',
        url,
        expires: 'This link expires in 24 hours.',
        appUrl: baseUrl,
      }),
      options,
    );
  } catch (error) {
    return revokeFailedDeliveryToken(
      deps.emailTokens,
      'email_verification',
      created.tokenHash,
      error,
    );
  }
}

async function sendEmailVerificationForEmail(
  deps: Pick<AuthEmailTokenServiceOptions, 'emailTokens' | 'userStore'>,
  input: { email: string },
  options: AuthEmailOptions = {},
): Promise<AuthEmailDeliveryResult | null> {
  const user = await findUserByEmail(deps.userStore, input.email);
  if (!user || user.emailVerified !== null) return null;

  const now = Date.now();
  const existing = await deps.emailTokens.findRecentToken({
    userId: user.id,
    purpose: 'email_verification',
    now,
    createdAfter: now - EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  });
  if (existing) return null;

  return sendEmailVerification(deps, { userId: user.id, email: user.email }, options);
}

async function sendPasswordResetEmail(
  deps: Pick<AuthEmailTokenServiceOptions, 'emailTokens' | 'userStore'>,
  input: { email: string },
  options: AuthEmailOptions = {},
): Promise<AuthEmailDeliveryResult | null> {
  const user = await findUserByEmail(deps.userStore, input.email);
  if (!user) return null;

  const now = Date.now();
  const existing = await deps.emailTokens.findRecentToken({
    userId: user.id,
    purpose: 'password_reset',
    now,
    createdAfter: now - PASSWORD_RESET_RESEND_COOLDOWN_MS,
  });
  if (existing) return null;

  const created = await createPasswordResetToken(deps.emailTokens, {
    userId: user.id,
    email: user.email,
  });
  const baseUrl = normalizeBaseUrl(options.appUrl);
  const url = `${baseUrl}${resetPasswordPath(created.token)}`;
  try {
    return await sendAuthEmail(
      {
        to: user.email,
        subject: '[Provon] Reset your password.',
        text: `Reset your Provon password by opening this link within 1 hour: ${url}`,
        url,
      },
      buildEmailHtml(options.renderer, {
        purpose: 'password_reset',
        heading: 'Reset your password',
        body: 'Use this secure link to choose a new password for your Provon account.',
        action: 'Reset password',
        url,
        expires: 'This link expires in 1 hour.',
        appUrl: baseUrl,
      }),
      options,
    );
  } catch (error) {
    return revokeFailedDeliveryToken(deps.emailTokens, 'password_reset', created.tokenHash, error);
  }
}

async function createEmailVerificationToken(
  repository: AuthEmailTokenRepository,
  input: { userId: string; email: string },
): Promise<CreatedAuthEmailToken> {
  return createAuthEmailToken(repository, {
    userId: input.userId,
    email: input.email,
    purpose: 'email_verification',
    ttlMs: EMAIL_VERIFICATION_TOKEN_TTL_MS,
  });
}

async function createPasswordResetToken(
  repository: AuthEmailTokenRepository,
  input: { userId: string; email: string },
): Promise<CreatedAuthEmailToken> {
  return createAuthEmailToken(repository, {
    userId: input.userId,
    email: input.email,
    purpose: 'password_reset',
    ttlMs: PASSWORD_RESET_TOKEN_TTL_MS,
  });
}

async function createAuthEmailToken(
  repository: AuthEmailTokenRepository,
  input: { userId: string; email: string; purpose: AuthEmailTokenPurpose; ttlMs: number },
): Promise<CreatedAuthEmailToken> {
  const recordId = createEmailTokenRecordId();
  const token = randomBase64Url(32);
  const tokenHash = await hashAuthEmailToken(token);
  const now = Date.now();
  const expiresAt = now + input.ttlMs;

  await repository.createToken({
    id: recordId,
    userId: input.userId,
    email: normalizeEmail(input.email) ?? input.email,
    purpose: input.purpose,
    tokenHash,
    expiresAt,
    now,
  });

  return { token, tokenHash, expiresAt };
}

async function revokeFailedDeliveryToken(
  repository: AuthEmailTokenRepository,
  purpose: AuthEmailTokenPurpose,
  tokenHash: string,
  deliveryError: unknown,
): Promise<never> {
  try {
    await repository.revokeToken({ purpose, tokenHash });
  } catch (cleanupError) {
    throw new AggregateError(
      [deliveryError, cleanupError],
      'Auth email delivery and token cleanup failed',
    );
  }
  throw deliveryError;
}

async function sendAuthEmail(
  email: AuthEmailDelivery,
  html: string | undefined,
  options: AuthEmailOptions,
): Promise<AuthEmailDeliveryResult> {
  const delivery = html ? { ...email, html } : email;
  return options.delivery ? options.delivery.deliver(delivery) : { ...delivery, delivery: 'noop' };
}

function buildEmailHtml(
  renderer: AuthEmailOptions['renderer'],
  input: Parameters<NonNullable<AuthEmailOptions['renderer']>['render']>[0],
): string | undefined {
  return renderer?.render(input);
}

function hashAuthEmailToken(token: string): Promise<string> {
  return sha256Base64Url(token);
}

async function findUserByEmail(
  userStore: UserStore,
  email: string,
): Promise<{
  id: string;
  email: string;
  name: string | null;
  emailVerified: number | null;
} | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return userStore.findByEmail(normalized);
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || !email.includes('@')) return null;
  return email;
}
