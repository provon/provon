import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OTLP_CLEANUP_INTERVAL_MS,
  DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS,
  DEFAULT_OTLP_FLUSH_MAX_BYTES,
  DEFAULT_OTLP_FLUSH_MAX_ROWS,
  DEFAULT_OTLP_MAX_BATCH_BYTES,
  DEFAULT_OTLP_MAX_BYTES,
  DEFAULT_OTLP_MAX_JOB_BYTES,
  DEFAULT_OTLP_MAX_PENDING_JOBS,
  DEFAULT_OTLP_WORKER_BATCH_SIZE,
  DEFAULT_OTLP_WORKER_INTERVAL_MS,
  DEFAULT_OTLP_WORKER_LOCK_MS,
  loadOtlpOptions,
} from './runtime-options.js';

describe('loadOtlpOptions', () => {
  it('returns every default on an empty source', () => {
    const issues: string[] = [];
    const opts = loadOtlpOptions({}, issues);
    expect(opts).toEqual({
      maxBodyBytes: DEFAULT_OTLP_MAX_BYTES,
      maxBatchBytes: DEFAULT_OTLP_MAX_BATCH_BYTES,
      maxJobBytes: DEFAULT_OTLP_MAX_JOB_BYTES,
      workerIntervalMs: DEFAULT_OTLP_WORKER_INTERVAL_MS,
      workerBatchSize: DEFAULT_OTLP_WORKER_BATCH_SIZE,
      workerLockMs: DEFAULT_OTLP_WORKER_LOCK_MS,
      flushMaxRows: DEFAULT_OTLP_FLUSH_MAX_ROWS,
      flushMaxBytes: DEFAULT_OTLP_FLUSH_MAX_BYTES,
      cleanupIntervalMs: DEFAULT_OTLP_CLEANUP_INTERVAL_MS,
      cleanupOlderThanMs: DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS,
      maxPendingJobs: DEFAULT_OTLP_MAX_PENDING_JOBS,
    });
    expect(issues).toHaveLength(0);
  });

  it('overrides execution parameters from env on both platforms', () => {
    const source = {
      PROVON_OTLP_MAX_BYTES: '2048',
      PROVON_OTLP_MAX_BATCH_BYTES: '4096',
      PROVON_OTLP_MAX_JOB_BYTES: '8192',
      PROVON_OTLP_WORKER_BATCH_SIZE: '77',
      PROVON_OTLP_WORKER_LOCK_MS: '12345',
      PROVON_OTLP_FLUSH_MAX_ROWS: '500',
      PROVON_OTLP_FLUSH_MAX_BYTES: '1024',
      PROVON_OTLP_MAX_PENDING_JOBS: '999',
    };
    const node = loadOtlpOptions(source, [], { schedule: 'read' });
    const cf = loadOtlpOptions(source, [], { schedule: 'default' });
    for (const opts of [node, cf]) {
      expect(opts.maxBodyBytes).toBe(2048);
      expect(opts.maxBatchBytes).toBe(4096);
      expect(opts.maxJobBytes).toBe(8192);
      expect(opts.workerBatchSize).toBe(77);
      expect(opts.workerLockMs).toBe(12345);
      expect(opts.flushMaxRows).toBe(500);
      expect(opts.flushMaxBytes).toBe(1024);
      expect(opts.maxPendingJobs).toBe(999);
    }
  });

  it('reads schedule fields on Node (schedule: read) but pins them on CF (schedule: default)', () => {
    const source = {
      PROVON_OTLP_WORKER_INTERVAL_MS: '100',
      PROVON_OTLP_CLEANUP_INTERVAL_MS: '200',
      PROVON_OTLP_CLEANUP_OLDER_THAN_MS: '300',
    };
    const node = loadOtlpOptions(source, [], { schedule: 'read' });
    expect(node.workerIntervalMs).toBe(100);
    expect(node.cleanupIntervalMs).toBe(200);
    expect(node.cleanupOlderThanMs).toBe(300);

    const cf = loadOtlpOptions(source, [], { schedule: 'default' });
    expect(cf.workerIntervalMs).toBe(DEFAULT_OTLP_WORKER_INTERVAL_MS);
    expect(cf.cleanupIntervalMs).toBe(DEFAULT_OTLP_CLEANUP_INTERVAL_MS);
    expect(cf.cleanupOlderThanMs).toBe(DEFAULT_OTLP_CLEANUP_OLDER_THAN_MS);
  });

  it('pushes issues and falls back to defaults for invalid numeric values', () => {
    const source = {
      PROVON_OTLP_MAX_BYTES: 'not-a-number',
      PROVON_OTLP_WORKER_BATCH_SIZE: '0',
      PROVON_OTLP_WORKER_LOCK_MS: '-5',
      PROVON_OTLP_MAX_PENDING_JOBS: '3.5',
    };
    const issues: string[] = [];
    const opts = loadOtlpOptions(source, issues);
    expect(opts.maxBodyBytes).toBe(DEFAULT_OTLP_MAX_BYTES);
    expect(opts.workerBatchSize).toBe(DEFAULT_OTLP_WORKER_BATCH_SIZE);
    expect(opts.workerLockMs).toBe(DEFAULT_OTLP_WORKER_LOCK_MS);
    expect(opts.maxPendingJobs).toBe(DEFAULT_OTLP_MAX_PENDING_JOBS);
    expect(issues).toEqual([
      'PROVON_OTLP_MAX_BYTES: must be a positive integer',
      'PROVON_OTLP_WORKER_BATCH_SIZE: must be a positive integer',
      'PROVON_OTLP_WORKER_LOCK_MS: must be a positive integer',
      'PROVON_OTLP_MAX_PENDING_JOBS: must be a positive integer',
    ]);
  });

  it('accepts real numbers in addition to numeric strings (Node process.env may hold either)', () => {
    const issues: string[] = [];
    const opts = loadOtlpOptions(
      { PROVON_OTLP_MAX_BYTES: 5242880, PROVON_OTLP_WORKER_LOCK_MS: 15000 },
      issues,
    );
    expect(opts.maxBodyBytes).toBe(5242880);
    expect(opts.workerLockMs).toBe(15000);
    expect(issues).toHaveLength(0);
  });
});
