import {
  AuthRateLimiterUnavailableError,
  type AuthRateLimitInput,
  type AuthRateLimiter,
} from '@provon/api/auth/rate-limit';

export interface CloudflareAuthRateLimiterOptions {
  identity: RateLimit;
  client: RateLimit;
}

export class CloudflareAuthRateLimiter implements AuthRateLimiter {
  constructor(private readonly bindings: CloudflareAuthRateLimiterOptions) {}

  async allow(input: AuthRateLimitInput): Promise<boolean> {
    try {
      const identityKey = await stableKey(
        `${input.action}\0${normalizeIdentifier(input.identifier)}`,
      );
      const clientAddress = input.request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
      const [identity, client] = await Promise.all([
        this.bindings.identity.limit({ key: identityKey }),
        this.bindings.client.limit({ key: `${input.action}:${clientAddress}` }),
      ]);
      return identity.success && client.success;
    } catch (error) {
      // Do not fail open: a missing/failing RateLimit binding must surface as a
      // 503 platform-unavailable error rather than silently admitting auth attempts.
      throw new AuthRateLimiterUnavailableError(input.action, error);
    }
  }
}

function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase();
}

async function stableKey(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
