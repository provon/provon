import { describe, expect, it, vi } from 'vitest';
import { logicalStoredByteLength } from '@provon/metering-store/usage/storage-fact';
import { TelemetryMeteringRecorder } from './telemetry-metering.js';
import { UsageReplayExpiredError } from '@provon/metering-store/usage/receipts';
import type { WarehouseUsageRecorder } from './warehouse-usage-recorder.js';

const span = (trace_id: string, span_id: string) => ({ trace_id, span_id }) as never;

interface UsageCommit {
  facts: { meter: string; usageUnits: number; meteredObjectId: string }[];
}

function recordingUsage(): { usage: WarehouseUsageRecorder; commits: UsageCommit[] } {
  const commits: UsageCommit[] = [];
  const usage = {
    commit: vi.fn(async (input: UsageCommit) => {
      commits.push(input);
      return { committed: true, factsCommitted: input.facts.length };
    }),
  } as unknown as WarehouseUsageRecorder;
  return { usage, commits };
}

function factsOf(call: UsageCommit): UsageCommit['facts'] {
  return call.facts;
}

describe('TelemetryMeteringRecorder', () => {
  it('returns a terminal rejection for expired incremental replay and validates immutable times', async () => {
    const { usage } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    vi.mocked(usage.commit).mockRejectedValueOnce(new UsageReplayExpiredError('expired'));
    const input = {
      organizationId: 'o',
      projectId: 'p',
      spans: [span('t', 's')],
      recordAcceptedAt: [100],
      producer: 'otlp_ingest' as const,
    };
    await expect(recorder.recordSpans(input)).resolves.toMatchObject({
      status: 'rejected',
      acceptedCount: 0,
    });
    await expect(recorder.recordSpans({ ...input, recordAcceptedAt: [] })).rejects.toThrow(
      'immutable acceptance time',
    );
    await expect(recorder.recordSpans({ ...input, recordAcceptedAt: [NaN] })).rejects.toThrow(
      'immutable acceptance time',
    );
  });
  it.each(['logs', 'metrics'] as const)(
    'keeps %s identities stable across changed and overlapping chunks',
    async (signal) => {
      const { usage, commits } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      const record = (firstRecordIndex: number, recordCount: number) =>
        recorder.recordBatch({
          organizationId: 'o',
          projectId: 'p',
          signal,
          sources: [{ jobId: 'j', idempotencyKey: 'payload', firstRecordIndex, recordCount }],
          recordAcceptedAt: Array.from(
            { length: recordCount },
            (_, index) => 100 + firstRecordIndex + index,
          ),
          producer: 'otlp_ingest',
        });
      await record(0, 3);
      await record(3, 2);
      await record(0, 2);
      await record(2, 2);
      await record(4, 1);
      const identities = new Set(
        commits
          .flatMap(factsOf)
          .filter((f) => f.meter === 'telemetry_records')
          .map((f) => f.meteredObjectId),
      );
      expect(identities.size).toBe(5);
    },
  );

  it('uses stable project/trace/span identities across Gateway and OTLP reports', async () => {
    const { usage, commits } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    const input = {
      organizationId: 'o',
      projectId: 'p',
      spans: [span('t', 's'), span('t', 's'), span('t', 's2')],
      recordAcceptedAt: [100, 100, 200],
      producer: 'gateway_capture' as const,
    };
    await recorder.recordSpans(input);
    await recorder.recordSpans({ ...input, spans: [span('t', 's')], recordAcceptedAt: [100] });
    await recorder.recordSpans({
      ...input,
      projectId: 'p2',
      spans: [span('t', 's')],
      recordAcceptedAt: [100],
    });
    const telemetry = commits
      .flatMap(factsOf)
      .filter((f) => f.meter === 'telemetry_records')
      .map((f) => f.meteredObjectId);
    expect(new Set(telemetry).size).toBe(3);
  });

  it('propagates commit failure so the ingest queue can retry, and skips empty input', async () => {
    const usage = {
      commit: vi.fn(async () => {
        throw new Error('unavailable');
      }),
    } as unknown as WarehouseUsageRecorder;
    const recorder = new TelemetryMeteringRecorder(usage);
    await recorder.recordSpans({
      organizationId: 'o',
      projectId: 'p',
      spans: [],
      recordAcceptedAt: [],
      producer: 'gateway_capture',
    });
    expect(usage.commit).not.toHaveBeenCalled();
    await expect(
      recorder.recordSpans({
        organizationId: 'o',
        projectId: 'p',
        spans: [span('t', 's')],
        recordAcceptedAt: [100],
        producer: 'gateway_capture',
      }),
    ).rejects.toThrow('unavailable');
  });

  it('derives individual identities from log/metric source ranges', async () => {
    const { usage, commits } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    await recorder.recordBatch({
      organizationId: 'o',
      projectId: 'p',
      signal: 'logs',
      sources: [
        { jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 0, recordCount: 2 },
        { jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 2, recordCount: 1 },
      ],
      recordAcceptedAt: [100, 200, 300],
      producer: 'otlp_ingest',
    });
    const call = commits[0]!;
    expect(factsOf(call).map((f) => f.meteredObjectId)).toEqual(
      [0, 1, 2].map((index) => JSON.stringify(['logs', 'p', 'hash', index])),
    );
  });

  it('emits a stable telemetry fact per span identity and never remaps the meter', async () => {
    const { usage, commits } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    await recorder.recordSpans({
      organizationId: 'o',
      projectId: 'p',
      spans: [span('t', 's1'), span('t', 's1'), span('t', 's2')],
      recordAcceptedAt: [100, 100, 200],
      producer: 'otlp_ingest',
    });
    const telemetry = commits.flatMap(factsOf);
    expect(telemetry).toHaveLength(2);
    expect(telemetry.every((f) => f.meter === 'telemetry_records')).toBe(true);
  });

  it('keeps the same source identity on redelivery', async () => {
    const { usage, commits } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    const input = {
      organizationId: 'o',
      projectId: 'p',
      spans: [span('t', 's')],
      recordAcceptedAt: [100],
      producer: 'otlp_ingest' as const,
    };
    await recorder.recordSpans(input);
    await recorder.recordSpans(input);
    expect(factsOf(commits[0]!)[0]!.meteredObjectId).toBe(factsOf(commits[1]!)[0]!.meteredObjectId);
  });

  it('preserves acceptance time across a retry at a later wall-clock time', async () => {
    const { usage, commits } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    const input = {
      organizationId: 'o',
      projectId: 'p',
      spans: [span('t', 's')],
      recordAcceptedAt: [42_000],
      producer: 'gateway_capture' as const,
    };
    await recorder.recordSpans(input);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(90_000);
    try {
      await recorder.recordSpans(input);
    } finally {
      clock.mockRestore();
    }
    expect(factsOf(commits[0]!)[0]).toMatchObject({ occurredAt: 42_000 });
    expect(commits[1]).toEqual(commits[0]);
  });

  it('returns an accepted outcome with the distinct fact count and reason', async () => {
    const { usage } = recordingUsage();
    const recorder = new TelemetryMeteringRecorder(usage);
    await expect(
      recorder.recordSpans({
        organizationId: 'o',
        projectId: 'p',
        spans: [span('t', 's1'), span('t', 's2')],
        recordAcceptedAt: [100, 200],
        producer: 'otlp_ingest',
      }),
    ).resolves.toMatchObject({ status: 'accepted', acceptedCount: 2 });
    await expect(
      recorder.recordBatch({
        organizationId: 'o',
        projectId: 'p',
        signal: 'logs',
        sources: [{ jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 0, recordCount: 3 }],
        recordAcceptedAt: [100, 200, 300],
        producer: 'otlp_ingest',
      }),
    ).resolves.toMatchObject({ status: 'accepted', acceptedCount: 3 });
  });

  it.each(['recordSpans', 'recordBatch'] as const)(
    'emits no facts for platform_internal on %s',
    async (method) => {
      const { usage } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      if (method === 'recordSpans') {
        await recorder.recordSpans({
          organizationId: 'o',
          projectId: 'p',
          spans: [span('t', 's1'), span('t', 's2')],
          recordAcceptedAt: [100, 200],
          producer: 'platform_internal',
        });
      } else {
        await recorder.recordBatch({
          organizationId: 'o',
          projectId: 'p',
          signal: 'logs',
          sources: [{ jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 0, recordCount: 2 }],
          recordAcceptedAt: [100, 200],
          producer: 'platform_internal',
        });
      }
      expect(usage.commit).not.toHaveBeenCalled();
    },
  );

  describe('storage byte-days', () => {
    it('grants one storage_byte_days fact per accepted span in a separate commit', async () => {
      const { usage, commits } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      const spans = [span('t', 's1'), span('t', 's1'), span('t', 's2')];
      const outcome = await recorder.recordSpans({
        organizationId: 'o',
        projectId: 'p',
        spans,
        recordAcceptedAt: [100, 100, 200],
        producer: 'otlp_ingest',
        retentionDays: 90,
      });
      expect(commits).toHaveLength(2);
      const storageFacts = factsOf(commits[1]!);
      expect(storageFacts).toHaveLength(2);
      expect(outcome).toMatchObject({ status: 'accepted', acceptedCount: 2 });
      const bytes1 = logicalStoredByteLength(spans[0]);
      const bytes2 = logicalStoredByteLength(spans[2]);
      expect(storageFacts.map((f) => f.usageUnits)).toEqual([bytes1 * 90, bytes2 * 90]);
      const countIds = factsOf(commits[0]!)
        .filter((f) => f.meter === 'telemetry_records')
        .map((f) => f.meteredObjectId)
        .sort();
      expect(storageFacts.map((f) => f.meteredObjectId).sort()).toEqual(countIds);
    });

    it('emits no storage facts without a retention window', async () => {
      const { usage, commits } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      await recorder.recordSpans({
        organizationId: 'o',
        projectId: 'p',
        spans: [span('t', 's')],
        recordAcceptedAt: [100],
        producer: 'otlp_ingest',
      });
      await recorder.recordSpans({
        organizationId: 'o',
        projectId: 'p',
        spans: [span('t', 's')],
        recordAcceptedAt: [100],
        producer: 'otlp_ingest',
        retentionDays: 0,
      });
      expect(commits).toHaveLength(2);
      for (const call of commits) {
        expect(factsOf(call).every((f) => f.meter === 'telemetry_records')).toBe(true);
      }
    });

    it('grants aligned byte-days for log/metric record batches', async () => {
      const { usage, commits } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      await recorder.recordBatch({
        organizationId: 'o',
        projectId: 'p',
        signal: 'logs',
        sources: [
          { jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 0, recordCount: 2 },
          { jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 2, recordCount: 1 },
        ],
        recordAcceptedAt: [100, 200, 300],
        producer: 'otlp_ingest',
        retentionDays: 30,
        recordLogicalBytes: [100, 200, 300],
      });
      const storageCommit = commits[1]!;
      expect(factsOf(storageCommit).map((f) => f.usageUnits)).toEqual([3_000, 6_000, 9_000]);
    });

    it('throws when recordBytes is missing or misaligned rather than billing wrong byte-days', async () => {
      const { usage } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      const base = {
        organizationId: 'o',
        projectId: 'p',
        signal: 'logs' as const,
        sources: [{ jobId: 'j', idempotencyKey: 'hash', firstRecordIndex: 0, recordCount: 2 }],
        recordAcceptedAt: [100, 200],
        producer: 'otlp_ingest' as const,
      };
      await expect(recorder.recordBatch({ ...base, retentionDays: 30 })).rejects.toThrow(
        /recordLogicalBytes must list one logical byte size per accepted record/,
      );
      await expect(
        recorder.recordBatch({ ...base, retentionDays: 30, recordLogicalBytes: [100] }),
      ).rejects.toThrow(/for 2 records/);
      expect(usage.commit).not.toHaveBeenCalled();
    });

    it('rejects a malformed retention window', async () => {
      const { usage } = recordingUsage();
      const recorder = new TelemetryMeteringRecorder(usage);
      await expect(
        recorder.recordSpans({
          organizationId: 'o',
          projectId: 'p',
          spans: [span('t', 's')],
          recordAcceptedAt: [100],
          producer: 'otlp_ingest',
          retentionDays: 1.5,
        }),
      ).rejects.toThrow(/Retention days must be a non-negative safe integer/);
    });
  });
});
