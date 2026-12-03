type ShutdownSignal = 'SIGINT' | 'SIGTERM';

export interface BootstrapServer {
  readonly url: string;
  readonly dbUrl: string;
  close(): Promise<void>;
  /**
   * Best-effort teardown of only this process's owned connections when the
   * graceful deadline lapses or a second signal arrives. Implementations must
   * never call `process.exit` themselves; the bootstrap owns the exit code.
   */
  forceShutdown?: () => void;
}

export interface BootstrapProcess {
  once(signal: ShutdownSignal, listener: () => void): unknown;
  exit(code: number): void;
}

export interface BootstrapLogger {
  log(message: string): void;
  error(message: string, error: unknown): void;
}

export interface BootstrapOptions {
  start: () => Promise<BootstrapServer>;
  process?: BootstrapProcess;
  logger?: BootstrapLogger;
  /** Graceful close budget before owned connections are force-dropped. */
  shutdownGracePeriodMs?: number;
  /** Injectable timers so shutdown tests never depend on real wall clocks. */
  timers?: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>;
}

export interface BootstrappedServer {
  server: BootstrapServer;
  shutdown(signal: ShutdownSignal): Promise<void>;
}

/** POSIX-style exit codes for the two interactive terminal signals. */
export const DEFAULT_SHUTDOWN_GRACE_PERIOD_MS = 10_000;

export function forceExitCode(signal: ShutdownSignal): number {
  return signal === 'SIGINT' ? 130 : 143;
}

export async function bootstrap(options: BootstrapOptions): Promise<BootstrappedServer> {
  const runtimeProcess = options.process ?? process;
  const logger = options.logger ?? console;
  const timers = options.timers ?? globalThis;
  const configuredGrace = options.shutdownGracePeriodMs;
  const graceMs =
    typeof configuredGrace === 'number' && Number.isFinite(configuredGrace) && configuredGrace > 0
      ? configuredGrace
      : DEFAULT_SHUTDOWN_GRACE_PERIOD_MS;
  const server = await options.start();
  let shutdownPromise: Promise<void> | undefined;
  const forced = { value: false };
  const finished = { value: false };

  logger.log(`provon node-server: listening on ${server.url}`);
  logger.log(`provon node-server: database ${describeDatabaseUrl(server.dbUrl)}`);

  const shutdown = (signal: ShutdownSignal): Promise<void> => {
    if (shutdownPromise) {
      // A second signal while the first graceful close is still running forces
      // the owned resources down instead of silently waiting for the budget.
      // Once the close has settled, extra signals must not repeat the exit.
      if (!forced.value && !finished.value) {
        forced.value = true;
        logger.log(`provon node-server: second ${signal} received; forcing shutdown`);
        invokeForcedShutdown(server, logger);
        runtimeProcess.exit(forceExitCode(signal));
      }
      return shutdownPromise;
    }
    shutdownPromise = closeServer(
      signal,
      server,
      runtimeProcess,
      logger,
      graceMs,
      timers,
      forced,
      finished,
    );
    return shutdownPromise;
  };

  runtimeProcess.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  runtimeProcess.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  return { server, shutdown };
}

export function describeDatabaseUrl(dbUrl: string): string {
  if (dbUrl === ':memory:' || dbUrl.endsWith(':memory:')) return 'in-memory';
  if (dbUrl.startsWith('file:')) return 'filesystem';
  if (dbUrl.startsWith('libsql:') && !dbUrl.startsWith('libsql://')) return 'filesystem';
  if (dbUrl.startsWith('libsql://') || dbUrl.startsWith('https:') || dbUrl.startsWith('wss:')) {
    return 'remote libSQL';
  }
  return 'configured';
}

async function closeServer(
  signal: ShutdownSignal,
  server: BootstrapServer,
  runtimeProcess: BootstrapProcess,
  logger: BootstrapLogger,
  graceMs: number,
  timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>,
  forced: { value: boolean },
  finished: { value: boolean },
): Promise<void> {
  logger.log(`provon node-server: ${signal} received, shutting down`);
  const timer = timers.setTimeout(() => {
    forced.value = true;
    logger.error(
      `Graceful shutdown exceeded ${graceMs}ms; terminating owned connections`,
      undefined,
    );
    invokeForcedShutdown(server, logger);
    runtimeProcess.exit(forceExitCode(signal));
  }, graceMs);

  try {
    await server.close();
    timers.clearTimeout(timer);
    if (!forced.value) runtimeProcess.exit(0);
  } catch (error) {
    timers.clearTimeout(timer);
    if (!forced.value) {
      logger.error('Error during graceful shutdown:', error);
      runtimeProcess.exit(1);
    }
  } finally {
    finished.value = true;
  }
}

function invokeForcedShutdown(server: BootstrapServer, logger: BootstrapLogger): void {
  try {
    server.forceShutdown?.();
  } catch (error) {
    // The exit decision must not be skipped because a teardown callback threw.
    logger.error('Forced shutdown callback failed; proceeding with forced exit', error);
  }
}
