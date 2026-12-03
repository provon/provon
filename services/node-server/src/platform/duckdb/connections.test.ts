import { describe, expect, it, vi } from 'vitest';
import type { DuckDBExecutor } from './query-executor.js';
import { createDuckDBConnectionManager } from './connections.js';

describe('DuckDBConnectionManager', () => {
  it('closes every executor it creates', async () => {
    const first = fakeExecutor();
    const second = fakeExecutor();
    const createExecutor = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const manager = createDuckDBConnectionManager({ createExecutor });

    expect(manager.createExecutor({ localPath: 'first.duckdb' })).toBe(first);
    expect(manager.createExecutor({ localPath: 'second.duckdb' })).toBe(second);

    await manager.closeAll();

    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
  });

  it('does not close an executor twice after explicit close', async () => {
    const executor = fakeExecutor();
    const manager = createDuckDBConnectionManager({
      createExecutor: vi.fn().mockReturnValue(executor),
    });

    const created = manager.createExecutor({ localPath: 'telemetry.duckdb' });
    await manager.closeExecutor(created);
    await manager.closeAll();

    expect(executor.close).toHaveBeenCalledOnce();
  });

  it('closes every executor when one close fails', async () => {
    const closeError = new Error('first close failed');
    const first = fakeExecutor();
    const second = fakeExecutor();
    first.close = vi.fn().mockRejectedValue(closeError);
    const manager = createDuckDBConnectionManager({
      createExecutor: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
    });
    manager.createExecutor({ localPath: 'first.duckdb' });
    manager.createExecutor({ localPath: 'second.duckdb' });

    await expect(manager.closeAll()).rejects.toBe(closeError);

    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
  });

  it('rejects new executors after closeAll', async () => {
    const manager = createDuckDBConnectionManager({
      createExecutor: vi.fn().mockReturnValue(fakeExecutor()),
    });

    await manager.closeAll();

    expect(() => manager.createExecutor({ localPath: 'telemetry.duckdb' })).toThrow(
      'Node DuckDB connection manager is closed',
    );
  });
});

function fakeExecutor(): DuckDBExecutor {
  return {
    execute: async <T = Record<string, unknown>>() => ({
      rows: [] as T[],
    }),
    close: vi.fn().mockResolvedValue(undefined),
  };
}
