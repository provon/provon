import { jsonErrorResponse } from '../http/hono/responses.js';

export type AuthRateLimitAction =
  | 'credentials_sign_in'
  | 'password_register'
  | 'password_reset'
  | 'password_reset_request'
  | 'email_verify'
  | 'email_verification_request';

export interface AuthRateLimitInput {
  action: AuthRateLimitAction;
  identifier: string;
  request: Request;
}

export interface AuthRateLimiter {
  allow(input: AuthRateLimitInput): Promise<boolean>;
}

/**
 * Raised when a configured rate limiter binding cannot be reached or evaluated.
 * Distinct from normal quota exhaustion (429): the platform dependency itself is
 * unavailable, so routes project this as 503 instead of a client quota response.
 */
export class AuthRateLimiterUnavailableError extends Error {
  readonly code = 'RATE_LIMITER_UNAVAILABLE';
  readonly httpStatus = 503;
  readonly action: AuthRateLimitAction;

  constructor(action: AuthRateLimitAction, cause: unknown) {
    super(`Authentication rate limiter unavailable for action "${action}".`, { cause });
    this.name = 'AuthRateLimiterUnavailableError';
    this.action = action;
  }
}

export function authRateLimitResponse(): Response {
  return Response.json(
    {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many attempts. Try again in a minute.',
        details: {},
      },
    },
    {
      status: 429,
      headers: { 'retry-after': '60' },
    },
  );
}

export function authRateLimiterUnavailableResponse(action: AuthRateLimitAction): Response {
  return jsonErrorResponse(
    503,
    'RATE_LIMITER_UNAVAILABLE',
    'Authentication rate limiter temporarily unavailable.',
    { action },
  );
}

/**
 * Applies a rate limit when a limiter is configured.
 *
 * Returns the 429 quota response to send, a 503 response when the limiter binding
 * itself fails, or `null` to continue. Deployments without a limiter are never
 * rate limited; a binding failure must not silently admit the request.
 */
export async function enforceAuthRateLimit(
  limiter: AuthRateLimiter | undefined,
  action: AuthRateLimitAction,
  identifier: string,
  request: Request,
): Promise<Response | null> {
  if (!limiter) return null;
  let allowed: boolean;
  try {
    allowed = await limiter.allow({ action, identifier, request });
  } catch (error) {
    if (error instanceof AuthRateLimiterUnavailableError) {
      return authRateLimiterUnavailableResponse(action);
    }
    throw error;
  }
  return allowed ? null : authRateLimitResponse();
}
