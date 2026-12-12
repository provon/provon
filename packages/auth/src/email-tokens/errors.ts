/**
 * Typed failures for email-token verification and password reset.
 *
 * The persistence commands reject with this type when a token is unknown,
 * already consumed, or past its TTL, so the HTTP layer can map the condition
 * to a client error instead of a generic 500.
 */
export class InvalidOrExpiredTokenError extends Error {
  constructor(message = 'Invalid or expired token') {
    super(message);
    this.name = 'InvalidOrExpiredTokenError';
  }
}
