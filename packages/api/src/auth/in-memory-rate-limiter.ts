import type { AuthRateLimitInput, AuthRateLimiter } from './rate-limit.js';

interface WindowState {
  count: number;
  resetAt: number;
}

export interface InMemoryAuthRateLimiterOptions {
  now?: () => number;
  identityLimit?: number;
  clientLimit?: number;
  windowMs?: number;
  maxEntries?: number;
}

export class InMemoryAuthRateLimiter implements AuthRateLimiter {
  private readonly windows = new Map<string, WindowState>();
  private readonly now: () => number;
  private readonly identityLimit: number;
  private readonly clientLimit: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;

  constructor(options: InMemoryAuthRateLimiterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.identityLimit = options.identityLimit ?? 6;
    this.clientLimit = options.clientLimit ?? 60;
    this.windowMs = options.windowMs ?? 60_000;
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  async allow(input: AuthRateLimitInput): Promise<boolean> {
    const now = this.now();
    this.prune(now);
    const identity = await stableKey(`${input.action}\0${input.identifier.trim().toLowerCase()}`);
    const client = clientAddress(input.request);
    return (
      this.consume(`identity:${identity}`, this.identityLimit, now) &&
      this.consume(`client:${input.action}:${client}`, this.clientLimit, now)
    );
  }

  private consume(key: string, limit: number, now: number): boolean {
    const current = this.windows.get(key);
    if (!current || current.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    current.count += 1;
    return current.count <= limit;
  }

  private prune(now: number): void {
    if (this.windows.size < this.maxEntries) return;
    for (const [key, state] of this.windows) {
      if (state.resetAt <= now) this.windows.delete(key);
    }
    while (this.windows.size >= this.maxEntries) {
      const oldest = this.windows.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.windows.delete(oldest);
    }
  }
}

async function stableKey(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function clientAddress(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',', 1)[0]?.trim() ||
    'unknown-client'
  );
}
