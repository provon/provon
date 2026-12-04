import { describe, expect, it } from 'vitest';
import type { Context } from './dsh-types.js';
import type { Config } from './config.js';
import { apply } from './index.js';

const config: Config = {
  apiOrigin: 'https://api.provon.dev',
  apiKey: '',
  apiKeyEnv: 'PROVON_API_KEY',
  projectId: '',
  mode: 'observe',
  guardEnabled: true,
  traceEnabled: true,
  traceContent: 'full',
  guardFailMode: 'open',
  guardTimeoutMs: 3000,
  flushIntervalMs: 2000,
  spoolDir: '/tmp/provon-dsh-index-test',
  workbenchUrl: '',
};

describe('apply', () => {
  it('registers the guard and trace listeners without a key', () => {
    const listeners = new Map<string, unknown>();
    const ctx = {
      on: (event: string, listener: unknown) => {
        listeners.set(event, listener);
        return () => undefined;
      },
      effect: (callback: () => void) => {
        callback();
        return () => undefined;
      },
      get: () => undefined,
      logger: { info: () => undefined, warn: () => undefined },
    } as unknown as Context;

    expect(() => apply(ctx, config)).not.toThrow();
    expect(listeners.has('tools/pre-execute')).toBe(true);
    expect(listeners.has('session/event')).toBe(true);
    expect(listeners.has('session/disposed')).toBe(true);
    expect(listeners.has('llm-pi-ai/request-headers')).toBe(true);
  });
});
