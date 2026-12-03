import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DATA_RETENTION_BATCH_SIZE,
  DEFAULT_DATA_RETENTION_DELETE_MAX_FILES,
  DEFAULT_DATA_RETENTION_DELETE_TIMEOUT_MS,
  DEFAULT_DATA_RETENTION_INTERVAL_MS,
  DEFAULT_DATA_RETENTION_MAX_RETRIES,
  loadDataRetentionOptions,
} from './data-retention.js';

describe('loadDataRetentionOptions', () => {
  it('returns every default on an empty source', () => {
    const issues: string[] = [];
    const opts = loadDataRetentionOptions({}, issues);
    expect(opts).toEqual({
      intervalMs: DEFAULT_DATA_RETENTION_INTERVAL_MS,
      batchSize: DEFAULT_DATA_RETENTION_BATCH_SIZE,
      deleteTimeoutMs: DEFAULT_DATA_RETENTION_DELETE_TIMEOUT_MS,
      maxRetries: DEFAULT_DATA_RETENTION_MAX_RETRIES,
      deleteMaxFiles: DEFAULT_DATA_RETENTION_DELETE_MAX_FILES,
    });
    expect(issues).toHaveLength(0);
  });

  it('reads intervalMs on Node (interval: read) but pins it on CF (interval: default)', () => {
    const source = { PROVON_DATA_RETENTION_INTERVAL_MS: '123456' };
    const node = loadDataRetentionOptions(source, [], { interval: 'read' });
    expect(node.intervalMs).toBe(123456);

    const cf = loadDataRetentionOptions(source, [], { interval: 'default' });
    expect(cf.intervalMs).toBe(DEFAULT_DATA_RETENTION_INTERVAL_MS);
  });

  it('overrides batchSize/deleteTimeout/maxRetries/deleteMaxFiles on both platforms', () => {
    const source = {
      PROVON_DATA_RETENTION_BATCH_SIZE: '5',
      PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS: '15000',
      PROVON_DATA_RETENTION_MAX_RETRIES: '7',
      PROVON_DATA_RETENTION_DELETE_MAX_FILES: '64',
    };
    const node = loadDataRetentionOptions(source, [], { interval: 'read' });
    const cf = loadDataRetentionOptions(source, [], { interval: 'default' });
    for (const opts of [node, cf]) {
      expect(opts.batchSize).toBe(5);
      expect(opts.deleteTimeoutMs).toBe(15000);
      expect(opts.maxRetries).toBe(7);
      expect(opts.deleteMaxFiles).toBe(64);
    }
  });

  it('pushes issues and falls back for invalid values', () => {
    const source = {
      PROVON_DATA_RETENTION_BATCH_SIZE: '0',
      PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS: 'nope',
      PROVON_DATA_RETENTION_MAX_RETRIES: '-2',
      PROVON_DATA_RETENTION_DELETE_MAX_FILES: '4.2',
    };
    const issues: string[] = [];
    const opts = loadDataRetentionOptions(source, issues);
    expect(opts.batchSize).toBe(DEFAULT_DATA_RETENTION_BATCH_SIZE);
    expect(opts.deleteTimeoutMs).toBe(DEFAULT_DATA_RETENTION_DELETE_TIMEOUT_MS);
    expect(opts.maxRetries).toBe(DEFAULT_DATA_RETENTION_MAX_RETRIES);
    expect(opts.deleteMaxFiles).toBe(DEFAULT_DATA_RETENTION_DELETE_MAX_FILES);
    expect(issues).toEqual([
      'PROVON_DATA_RETENTION_BATCH_SIZE: must be a positive integer',
      'PROVON_DATA_RETENTION_DELETE_TIMEOUT_MS: must be a positive integer',
      'PROVON_DATA_RETENTION_MAX_RETRIES: must be a non-negative integer',
      'PROVON_DATA_RETENTION_DELETE_MAX_FILES: must be a positive integer',
    ]);
  });
});
