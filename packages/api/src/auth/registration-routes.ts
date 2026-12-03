import { Hono } from 'hono';
import type { AuthService } from './service.js';
import type { SessionRouteServices } from '../session/route-options.js';
import { publicRoute } from '../session/session-route.js';
import { enforceAuthRateLimit, type AuthRateLimiter } from './rate-limit.js';
import { readJsonObject, inputObject } from '../session/request-parsing.js';
import {
  emailVerificationInput,
  passwordRegisterInput,
  passwordResetInput,
  passwordResetRequestInput,
} from './registration-inputs.js';

/**
 * Sign-up and account-recovery endpoints under `/v1/auth/*`.
 *
 * These are separate from `identity/routes.ts` because they are reached by
 * users who have no session yet, so they mount with the Workspace resources and
 * their own rate limiter. `identity/routes.ts` covers the rest of `/v1/auth/*`
 * — sessions, providers, and the AuthJS backend — and mounts from
 * `bootstrap/host-assembly.ts` with different dependencies. The two sets of
 * paths do not overlap.
 */
export interface RegistrationRouteServices extends SessionRouteServices {
  auth: AuthService;
  authRateLimiter?: AuthRateLimiter;
}

export function createRegistrationRoutes(services: RegistrationRouteServices): Hono {
  const app = new Hono();

  app.post('/v1/auth/email-verifications', async (c) =>
    publicRoute(async () => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = emailVerificationInput(inputObject(body));
      const limited = await enforceAuthRateLimit(
        services.authRateLimiter,
        'email_verify',
        input.token,
        c.req.raw,
      );
      if (limited) return limited;
      return c.json(await services.auth.verifyEmail(input.token));
    }),
  );

  app.post('/v1/auth/email-verification-requests', async (c) =>
    publicRoute(async () => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = passwordResetRequestInput(inputObject(body));
      const limited = await enforceAuthRateLimit(
        services.authRateLimiter,
        'email_verification_request',
        input.email,
        c.req.raw,
      );
      if (limited) return limited;
      return c.json(await services.auth.sendEmailVerification(input));
    }),
  );

  app.post('/v1/auth/registrations', async (c) =>
    publicRoute(async () => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = passwordRegisterInput(inputObject(body));
      const limited = await enforceAuthRateLimit(
        services.authRateLimiter,
        'password_register',
        input.email,
        c.req.raw,
      );
      if (limited) return limited;
      return c.json(await services.auth.registerPasswordUser(input));
    }),
  );

  app.post('/v1/auth/password-resets', async (c) =>
    publicRoute(async () => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = passwordResetInput(inputObject(body));
      const limited = await enforceAuthRateLimit(
        services.authRateLimiter,
        'password_reset',
        input.token,
        c.req.raw,
      );
      if (limited) return limited;
      return c.json(await services.auth.resetPassword(input));
    }),
  );

  app.post('/v1/auth/password-reset-requests', async (c) =>
    publicRoute(async () => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = passwordResetRequestInput(inputObject(body));
      const limited = await enforceAuthRateLimit(
        services.authRateLimiter,
        'password_reset_request',
        input.email,
        c.req.raw,
      );
      if (limited) return limited;
      return c.json(await services.auth.sendPasswordReset(input));
    }),
  );

  return app;
}
