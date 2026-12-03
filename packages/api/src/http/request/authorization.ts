/**
 * `Authorization` header inspection.
 *
 * Pure header parsing with no authentication policy, so it lives in `http/` and
 * can be used by session plumbing and identity resolvers alike.
 */
export function hasBearerAuthorization(request: Request): boolean {
  return /^Bearer\s+/i.test(request.headers.get('authorization') ?? '');
}
