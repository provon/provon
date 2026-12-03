import { describe, expect, it, vi } from 'vitest';
import {
  bootstrap,
  describeDatabaseUrl,
  forceExitCode,
  type BootstrapLogger,
  type BootstrapProcess,
  type BootstrapServer,
} from './bootstrap.js';

interface Harness {
  server: BootstrapServer;
  process: BootstrapProcess;
  listeners: Map<string, () => void>;
  exit: ReturnType<typeof vi.fn>;
  logger: BootstrapLogger;
  timers: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

function makeHarness(close: () => Promise<void>, forceShutdown?: () => void): Harness {
  const listeners = new Map<string, () => void>();
  const exit = vi.fn();
  const process: BootstrapProcess = {
    once: (signal, listener) => listeners.set(signal, listener),
    exit,
  };
  const logger: BootstrapLogger = { log: vi.fn(), error: vi.fn() };
  const timers = { setTimeout: vi.fn(global.setTimeout), clearTimeout: vi.fn(global.clearTimeout) };
  const server: BootstrapServer = {
    url: 'http://127.0.0.1:3000',
    dbUrl: 'libsql://user:secret@database.example?authToken=secret',
    close,
    ...(forceShutdown ? { forceShutdown } : {}),
  };
  return { server, process, listeners, exit, logger, timers };
}

describe('node-server bootstrap', () => {
  it('closes gracefully once, clears the deadline timer, and exits 0', async () => {
    const close = vi.fn(async () => undefined);
    const forceShutdown = vi.fn();
    const harness = makeHarness(close, forceShutdown);

    await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
    });

    harness.listeners.get('SIGINT')?.();
    await vi.waitFor(() => expect(harness.exit).toHaveBeenCalledWith(0));

    expect(close).toHaveBeenCalledTimes(1);
    expect(harness.timers.clearTimeout).toHaveBeenCalledTimes(1);
    expect(forceShutdown).not.toHaveBeenCalled();
    expect(harness.exit).toHaveBeenCalledTimes(1);
    expect(harness.exit).toHaveBeenCalledWith(0);
    expect(harness.logger.log).not.toHaveBeenCalledWith(expect.stringContaining('secret'));
  });

  it('forces owned resources down on a second signal without closing twice', async () => {
    let finishClose: (() => void) | undefined;
    const close = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    const forceShutdown = vi.fn();
    const harness = makeHarness(close, forceShutdown);

    const bootstrapped = await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
    });

    harness.listeners.get('SIGINT')?.();
    harness.listeners.get('SIGTERM')?.();

    expect(close).toHaveBeenCalledTimes(1);
    expect(forceShutdown).toHaveBeenCalledTimes(1);
    expect(harness.exit).toHaveBeenCalledTimes(1);
    expect(harness.exit).toHaveBeenCalledWith(143);

    finishClose?.();
    await bootstrapped.shutdown('SIGTERM');
    expect(harness.exit).toHaveBeenCalledTimes(1);
  });

  it('still exits when the forced shutdown callback itself throws', async () => {
    let finishClose: (() => void) | undefined;
    const close = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    const forceShutdown = vi.fn(() => {
      throw new Error('terminate blew up');
    });
    const harness = makeHarness(close, forceShutdown);

    await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
    });

    harness.listeners.get('SIGINT')?.();
    harness.listeners.get('SIGTERM')?.();

    expect(forceShutdown).toHaveBeenCalledTimes(1);
    expect(harness.exit).toHaveBeenCalledWith(143);
    expect(harness.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Forced shutdown callback failed'),
      expect.any(Error),
    );

    finishClose?.();
  });

  it('does not re-exit for signals arriving after the graceful close finished', async () => {
    const close = vi.fn(async () => undefined);
    const forceShutdown = vi.fn();
    const harness = makeHarness(close, forceShutdown);

    const bootstrapped = await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
    });

    await bootstrapped.shutdown('SIGTERM');
    expect(harness.exit).toHaveBeenCalledWith(0);
    const callsBefore = harness.exit.mock.calls.length;

    await bootstrapped.shutdown('SIGTERM');
    expect(harness.exit).toHaveBeenCalledTimes(callsBefore);
    expect(forceShutdown).not.toHaveBeenCalled();
  });

  it.each([0, -5, Number.NaN])('falls back to the default grace budget for %s', async (invalid) => {
    const close = vi.fn(async () => undefined);
    const harness = makeHarness(close);

    const bootstrapped = await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
      shutdownGracePeriodMs: invalid,
    });

    await bootstrapped.shutdown('SIGINT');
    expect(harness.exit).toHaveBeenCalledWith(0);
  });

  it('invokes the deadline force path when graceful close hangs past the budget', async () => {
    let finishClose: (() => void) | undefined;
    const close = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    const forceShutdown = vi.fn();
    const harness = makeHarness(close, forceShutdown);

    const bootstrapped = await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      shutdownGracePeriodMs: 20,
    });

    harness.listeners.get('SIGINT')?.();
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(close).toHaveBeenCalledTimes(1);
    expect(forceShutdown).toHaveBeenCalledTimes(1);
    expect(harness.exit).toHaveBeenCalledWith(forceExitCode('SIGINT'));

    finishClose?.();
    await bootstrapped.shutdown('SIGINT');
  });

  it('exits 1 when graceful close throws and still clears the deadline timer', async () => {
    const close = vi.fn(async () => {
      throw new Error('close failed');
    });
    const harness = makeHarness(close);

    const bootstrapped = await bootstrap({
      start: async () => harness.server,
      process: harness.process,
      logger: harness.logger,
      timers: harness.timers,
    });

    await expect(bootstrapped.shutdown('SIGTERM')).resolves.toBeUndefined();
    expect(harness.exit).toHaveBeenCalledWith(1);
    expect(harness.timers.clearTimeout).toHaveBeenCalledTimes(1);
  });

  it.each([
    [':memory:', 'in-memory'],
    ['libsql:file:./meta.db', 'filesystem'],
    ['libsql:/srv/provon/meta.db', 'filesystem'],
    ['file:/srv/provon/meta.db', 'filesystem'],
    ['libsql://user:secret@example.com?token=secret', 'remote libSQL'],
  ])('describes %s without exposing its location', (dbUrl, expected) => {
    expect(describeDatabaseUrl(dbUrl)).toBe(expected);
  });
});
