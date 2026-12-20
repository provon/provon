import { describe, expect, it, vi } from 'vitest';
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
  memoryMode: 'off',
  memoryFile: 'MEMORY.md',
};

function mockContext(systemPrompt?: { context: ReturnType<typeof vi.fn> }) {
  const listeners = new Map<string, unknown>();
  const effects: Array<() => void> = [];
  const ctx = {
    on: (event: string, listener: unknown) => {
      listeners.set(event, listener);
      return () => undefined;
    },
    effect: (callback: () => void | (() => void)) => {
      const disposer = callback();
      if (typeof disposer === 'function') effects.push(disposer);
      return () => undefined;
    },
    get: (name: string) => (name === 'systemPrompt' ? systemPrompt : undefined),
    logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
  } as unknown as Context;
  return { ctx, listeners, effects };
}

describe('apply', () => {
  it('registers the guard and trace listeners without a key', () => {
    const { ctx, listeners } = mockContext();

    expect(() => apply(ctx, config)).not.toThrow();
    expect(listeners.has('tools/pre-execute')).toBe(true);
    expect(listeners.has('session/event')).toBe(true);
    expect(listeners.has('session/disposed')).toBe(true);
    expect(listeners.has('llm-pi-ai/request-headers')).toBe(true);
  });

  it('registers baseline and recall memory context injection in inject mode', () => {
    const context = { context: vi.fn(() => () => undefined) };
    const { ctx, listeners } = mockContext(context);

    apply(ctx, { ...config, memoryMode: 'inject' });

    expect(context.context).toHaveBeenCalledTimes(2);
    const names = context.context.mock.calls.map((call) => (call[0] as { name: string }).name);
    expect(names).toEqual(['provon:memory', 'provon:memory-recall']);
    expect(listeners.has('agent/pre-step')).toBe(true);
  });

  it('does not register injection when memoryMode is off', () => {
    const context = { context: vi.fn(() => () => undefined) };
    const { ctx, listeners } = mockContext(context);

    apply(ctx, { ...config, memoryMode: 'off' });

    expect(context.context).not.toHaveBeenCalled();
    expect(listeners.has('agent/pre-step')).toBe(false);
  });

  it('keeps session events for cwd when only memory is enabled (guard/trace off)', () => {
    const { ctx, listeners } = mockContext();

    apply(ctx, {
      ...config,
      guardEnabled: false,
      traceEnabled: false,
      memoryMode: 'inject',
    });

    expect(listeners.has('session/event')).toBe(true);
    expect(listeners.has('session/disposed')).toBe(true);
  });

  it('registers no session events when guard, trace and memory are all off', () => {
    const { ctx, listeners } = mockContext();

    apply(ctx, {
      ...config,
      guardEnabled: false,
      traceEnabled: false,
      memoryMode: 'off',
    });

    expect(listeners.has('session/event')).toBe(false);
  });

  it('skips injection gracefully when the host lacks systemPrompt', () => {
    const { ctx, listeners } = mockContext(undefined);

    expect(() => apply(ctx, { ...config, memoryMode: 'inject' })).not.toThrow();
    expect(listeners.has('agent/pre-step')).toBe(false);
  });
});
