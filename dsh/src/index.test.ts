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
  memoryMode: 'off',
};

function mockContext(systemPrompt?: { context: ReturnType<typeof vi.fn> }) {
  const listeners = new Map<string, unknown>();
  const effects: Array<() => void> = [];
  const services = new Map<string, unknown>();
  const pendingInjects: Array<{
    deps: readonly string[];
    callback: (scope: Context) => void;
  }> = [];
  if (systemPrompt) services.set('systemPrompt', systemPrompt);

  const createScope = (): Context => {
    const scope = {
      on: (event: string, listener: unknown) => {
        listeners.set(event, listener);
        return () => undefined;
      },
      effect: (callback: () => void | (() => void)) => {
        const disposer = callback();
        if (typeof disposer === 'function') effects.push(disposer);
        return () => undefined;
      },
      inject: (deps: readonly string[], callback: (scope: Context) => void) => {
        if (deps.every((dep) => services.has(dep))) callback(createScope());
        else pendingInjects.push({ deps, callback });
        return { dispose: async () => undefined };
      },
      get: (name: string) => services.get(name),
      logger: { info: () => undefined, warn: () => undefined, debug: () => undefined },
    } as unknown as Context;
    return scope;
  };

  const ctx = createScope();
  const provide = (name: string, service: unknown) => {
    services.set(name, service);
    for (const pending of pendingInjects.splice(0)) {
      if (pending.deps.every((dep) => services.has(dep))) pending.callback(createScope());
      else pendingInjects.push(pending);
    }
  };
  return { ctx, listeners, effects, pendingInjects, provide };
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

  it('registers session-start memory and check context injection in inject mode', () => {
    const context = { context: vi.fn(() => () => undefined) };
    const { ctx, listeners } = mockContext(context);

    apply(ctx, { ...config, memoryMode: 'inject' });

    expect(context.context).toHaveBeenCalledTimes(2);
    const names = context.context.mock.calls.map((call) => (call[0] as { name: string }).name);
    expect(names).toEqual(['provon:memory', 'provon:checks']);
    expect(listeners.has('agent/pre-step')).toBe(true);
  });

  it('keeps check context injection when memoryMode is off', () => {
    const context = { context: vi.fn(() => () => undefined) };
    const { ctx, listeners, pendingInjects } = mockContext(context);

    apply(ctx, { ...config, memoryMode: 'off' });

    expect(context.context).toHaveBeenCalledTimes(1);
    const names = context.context.mock.calls.map((call) => (call[0] as { name: string }).name);
    expect(names).toEqual(['provon:checks']);
    expect(listeners.has('agent/pre-step')).toBe(true);
    expect(pendingInjects).toHaveLength(0);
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

  it('registers memory injection when systemPrompt becomes available after apply', () => {
    const { ctx, listeners, provide } = mockContext();
    apply(ctx, { ...config, memoryMode: 'inject' });

    expect(listeners.has('tools/pre-execute')).toBe(true);
    expect(listeners.has('agent/pre-step')).toBe(false);

    const context = { context: vi.fn(() => () => undefined) };
    provide('systemPrompt', context);

    expect(context.context).toHaveBeenCalledTimes(2);
    const names = context.context.mock.calls.map((call) => (call[0] as { name: string }).name);
    expect(names).toEqual(['provon:memory', 'provon:checks']);
    expect(listeners.has('agent/pre-step')).toBe(true);
  });

  it('skips injection gracefully when the host never provides systemPrompt', () => {
    const { ctx, listeners } = mockContext();

    expect(() => apply(ctx, { ...config, memoryMode: 'inject' })).not.toThrow();
    expect(listeners.has('agent/pre-step')).toBe(false);
    expect(listeners.has('tools/pre-execute')).toBe(true);
    expect(listeners.has('session/event')).toBe(true);
  });
});
