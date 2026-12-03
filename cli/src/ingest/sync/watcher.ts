import { watch, type FSWatcher } from 'node:fs';
import type { RunSyncOnceInput, SyncOnceResult } from './sync-runner.js';
import { runSyncOnce } from './sync-runner.js';

export interface WatchSyncInput extends RunSyncOnceInput {
  pollIntervalMs: number;
  settleMs: number;
  signal?: AbortSignal;
  onResult?: (result: SyncOnceResult) => void;
  onWatcherError?: (error: unknown) => void;
}

export async function watchSync(input: WatchSyncInput): Promise<void> {
  let stopped = input.signal?.aborted === true;
  let running = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  let watcher: FSWatcher | null = null;

  const cleanup = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (interval) clearInterval(interval);
    watcher?.close();
  };

  const run = async () => {
    if (stopped) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      const result = await runSyncOnce(input);
      input.onResult?.(result);
    } finally {
      running = false;
      if (pending && !stopped) {
        pending = false;
        schedule();
      }
    }
  };

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = null;
        void run().catch(input.onWatcherError);
      },
      Math.max(0, input.settleMs),
    );
  };

  input.signal?.addEventListener('abort', cleanup, { once: true });
  await run();
  if (stopped) {
    cleanup();
    return;
  }

  try {
    watcher = watch(input.rootPath, { recursive: true }, schedule);
    watcher.on('error', input.onWatcherError ?? (() => {}));
  } catch (error) {
    input.onWatcherError?.(error);
  }

  interval = setInterval(schedule, Math.max(1_000, input.pollIntervalMs));

  await new Promise<void>((resolve) => {
    if (stopped) {
      resolve();
      return;
    }
    input.signal?.addEventListener(
      'abort',
      () => {
        cleanup();
        resolve();
      },
      { once: true },
    );
  });
}
