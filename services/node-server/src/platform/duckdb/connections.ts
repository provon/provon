import {
  createDuckDBExecutor,
  type DuckDBExecutor,
  type DuckDBConnectionOptions,
} from './query-executor.js';
import { runCleanupTasks } from '../../cleanup.js';

export interface DuckDBConnectionManager {
  createExecutor(opts: DuckDBConnectionOptions): DuckDBExecutor;
  closeExecutor(executor: DuckDBExecutor): Promise<void>;
  closeAll(): Promise<void>;
}

export interface DuckDBConnectionManagerOptions {
  readonly createExecutor?: (opts: DuckDBConnectionOptions) => DuckDBExecutor;
}

export function createDuckDBConnectionManager(
  opts: DuckDBConnectionManagerOptions = {},
): DuckDBConnectionManager {
  return new DefaultDuckDBConnectionManager(opts.createExecutor ?? createDuckDBExecutor);
}

class DefaultDuckDBConnectionManager implements DuckDBConnectionManager {
  private readonly executors = new Set<DuckDBExecutor>();
  private closed = false;

  constructor(private readonly createHandle: (opts: DuckDBConnectionOptions) => DuckDBExecutor) {}

  createExecutor(opts: DuckDBConnectionOptions): DuckDBExecutor {
    if (this.closed) {
      throw new Error('Node DuckDB connection manager is closed');
    }
    const executor = this.createHandle(opts);
    this.executors.add(executor);
    return executor;
  }

  async closeExecutor(executor: DuckDBExecutor): Promise<void> {
    if (!this.executors.delete(executor)) return;
    await executor.close();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const executors = [...this.executors];
    this.executors.clear();
    await runCleanupTasks(
      executors.map((executor) => () => executor.close()),
      'Failed to close Node DuckDB executors',
    );
  }
}
