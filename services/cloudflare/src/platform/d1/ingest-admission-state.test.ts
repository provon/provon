import type { IngestJob } from '@provon/observability/ingest/queue';
import { describe, expect, it } from 'vitest';
import { CloudflareD1IngestAdmissionStateStore } from './ingest-admission-state.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const projectOrganizations = {
  resolveOrganizationId: async () => TEST_ORGANIZATION_ID,
};

describe('CloudflareD1IngestAdmissionStateStore', () => {
  it('tracks admission pressure by project and signal', async () => {
    const store = new CloudflareD1IngestAdmissionStateStore(fakeD1Database(), projectOrganizations);

    await expect(
      store.reserve({ job: ingestJob('trace_1', 'traces'), maxPendingJobs: 1, nowMs: 1 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });
    await expect(
      store.reserve({ job: ingestJob('log_1', 'logs'), maxPendingJobs: 1, nowMs: 2 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });
    await expect(
      store.reserve({ job: ingestJob('trace_2', 'traces'), maxPendingJobs: 1, nowMs: 3 }),
    ).resolves.toMatchObject({ isBackpressured: true, pendingJobs: 1 });

    await expect(
      store.getPendingJobs({ projectId: TEST_PROJECT_ID, signal: 'metrics', nowMs: 4 }),
    ).resolves.toBe(0);

    await store.release({ job: ingestJob('trace_1', 'traces'), nowMs: 5 });
    await expect(
      store.reserve({ job: ingestJob('trace_2', 'traces'), maxPendingJobs: 1, nowMs: 6 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });
  });

  it('clears stale reservations before reserving capacity', async () => {
    const store = new CloudflareD1IngestAdmissionStateStore(
      fakeD1Database(),
      projectOrganizations,
      {
        staleReservationMs: 10,
        staleCleanupIntervalMs: 1,
      },
    );

    await expect(
      store.reserve({ job: ingestJob('trace_1', 'traces'), maxPendingJobs: 1, nowMs: 10 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });

    await expect(
      store.reserve({ job: ingestJob('trace_2', 'traces'), maxPendingJobs: 1, nowMs: 25 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });
  });

  it('clears stale reservations before reporting pending jobs', async () => {
    const store = new CloudflareD1IngestAdmissionStateStore(
      fakeD1Database(),
      projectOrganizations,
      {
        staleReservationMs: 10,
        staleCleanupIntervalMs: 1,
      },
    );

    await store.reserve({ job: ingestJob('trace_1', 'traces'), maxPendingJobs: 2, nowMs: 10 });
    await store.reserve({ job: ingestJob('trace_2', 'traces'), maxPendingJobs: 2, nowMs: 15 });

    await expect(
      store.getPendingJobs({ projectId: TEST_PROJECT_ID, signal: 'traces', nowMs: 30 }),
    ).resolves.toBe(0);
  });

  it('does not run stale cleanup for every reserve in the same scope', async () => {
    const db = fakeD1Database();
    const store = new CloudflareD1IngestAdmissionStateStore(db, projectOrganizations, {
      staleReservationMs: 10,
      staleCleanupIntervalMs: 100,
    });

    await store.reserve({ job: ingestJob('trace_1', 'traces'), maxPendingJobs: 10, nowMs: 20 });
    await store.reserve({ job: ingestJob('trace_2', 'traces'), maxPendingJobs: 10, nowMs: 30 });
    await store.reserve({ job: ingestJob('log_1', 'logs'), maxPendingJobs: 10, nowMs: 30 });

    expect(db.__calls.deleteStale).toBe(2);
  });

  it('uses a single D1 statement for successful new reservations', async () => {
    const db = fakeD1Database();
    const store = new CloudflareD1IngestAdmissionStateStore(db, projectOrganizations);

    await expect(
      store.reserve({ job: ingestJob('trace_1', 'traces'), maxPendingJobs: 10, nowMs: 1 }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 1 });

    expect(db.__calls.insertReturning).toBe(1);
    expect(db.__calls.readReservationStatus).toBe(0);
  });

  it('releases a batch of reservations with one D1 statement', async () => {
    const db = fakeD1Database();
    const store = new CloudflareD1IngestAdmissionStateStore(db, projectOrganizations);
    const first = ingestJob('trace_1', 'traces');
    const second = ingestJob('trace_2', 'traces');

    await store.reserve({ job: first, maxPendingJobs: 10, nowMs: 1 });
    await store.reserve({ job: second, maxPendingJobs: 10, nowMs: 2 });
    await store.releaseMany({ jobs: [first, second, first], nowMs: 3 });

    await expect(
      store.getPendingJobs({ projectId: TEST_PROJECT_ID, signal: 'traces', nowMs: 4 }),
    ).resolves.toBe(0);
    expect(db.__calls.deleteByJobIds).toBe(1);
  });
});

function ingestJob(id: string, signal: IngestJob['signal']): IngestJob {
  return {
    id,
    organizationId: TEST_ORGANIZATION_ID,
    projectId: TEST_PROJECT_ID,
    signal,
    payloadFormat: 'otlp_http_json_v1',
    contentType: 'application/json',
    blobKey: `otel/${id}.json`,
    payloadContentHash: `sha:${id}`,
    idempotencyKey: `idem:${id}`,
    sizeBytes: 1,
    createdAtMs: 1,
  };
}

interface FakeD1Database extends D1Database {
  __calls: {
    deleteByJobIds: number;
    deleteStale: number;
    insertReturning: number;
    readReservationStatus: number;
  };
}

function fakeD1Database(): FakeD1Database {
  const rows = new Map<
    string,
    { orgId: string; projectId: string; signal: IngestJob['signal']; reservedAt: number }
  >();
  const calls = {
    deleteByJobIds: 0,
    deleteStale: 0,
    insertReturning: 0,
    readReservationStatus: 0,
  };
  return {
    __calls: calls,
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const insertReservation = (): { pendingJobs: number } | null => {
        const [jobId, orgId, projectId, signal, reservedAt, maxPendingJobs] = bindings as [
          string,
          string,
          string,
          IngestJob['signal'],
          number,
          number,
        ];
        const pending = [...rows.values()].filter(
          (row) => row.orgId === orgId && row.projectId === projectId && row.signal === signal,
        ).length;
        if (pending < maxPendingJobs && !rows.has(jobId)) {
          rows.set(jobId, { orgId, projectId, signal, reservedAt });
          return { pendingJobs: pending + 1 };
        }
        return null;
      };
      return {
        bind(...values: unknown[]) {
          bindings = values;
          return this;
        },
        async run() {
          if (/^INSERT INTO ingest_admission_state/i.test(sql)) {
            insertReservation();
          } else if (/^DELETE FROM ingest_admission_state\s+WHERE job_id IN/i.test(sql)) {
            calls.deleteByJobIds += 1;
            for (const jobId of bindings as string[]) rows.delete(jobId);
          } else if (/^DELETE FROM ingest_admission_state\s+WHERE org_id/i.test(sql)) {
            calls.deleteStale += 1;
            const [orgId, projectId, signal, cutoffMs] = bindings as [
              string,
              string,
              IngestJob['signal'],
              number,
            ];
            for (const [jobId, row] of rows) {
              if (
                row.orgId === orgId &&
                row.projectId === projectId &&
                row.signal === signal &&
                row.reservedAt < cutoffMs
              ) {
                rows.delete(jobId);
              }
            }
          }
          return { success: true } as D1Result;
        },
        async first<T>() {
          if (/^INSERT INTO ingest_admission_state/i.test(sql)) {
            calls.insertReturning += 1;
            return insertReservation() as T | null;
          }
          if (/reservationCount/i.test(sql)) {
            calls.readReservationStatus += 1;
            const [jobId, orgId, projectId, signal] = bindings as [
              string,
              string,
              string,
              IngestJob['signal'],
            ];
            const matching = [...rows.entries()].filter(
              ([, row]) =>
                row.orgId === orgId && row.projectId === projectId && row.signal === signal,
            );
            return {
              pendingJobs: matching.length,
              reservationCount: matching.some(([id]) => id === jobId) ? 1 : 0,
            } as T;
          }
          const [orgId, projectId, signal] = bindings as [string, string, IngestJob['signal']];
          const pendingJobs = [...rows.values()].filter(
            (row) => row.orgId === orgId && row.projectId === projectId && row.signal === signal,
          ).length;
          return { pendingJobs } as T;
        },
      };
    },
  } as unknown as FakeD1Database;
}
