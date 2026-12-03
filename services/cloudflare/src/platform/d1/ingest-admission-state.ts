import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import type {
  IngestAdmissionStateStore,
  IngestBackpressureStatus,
  IngestJob,
  IngestSignal,
} from '@provon/observability/ingest/queue';

const TABLE_NAME = 'ingest_admission_state';
const DEFAULT_STALE_RESERVATION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_CLEANUP_INTERVAL_MS = 60_000;
const RELEASE_BATCH_SIZE = 100;

export interface CloudflareD1IngestAdmissionStateStoreOptions {
  /**
   * Admission rows are a soft backpressure guard, not the queue source of truth.
   * Keep the default generous so real backlog is not undercounted during a
   * downstream outage, while still healing rows that can no longer be released.
   */
  readonly staleReservationMs?: number;
  /**
   * Stale cleanup is intentionally throttled per org/project/signal scope. The
   * admission table is only a soft guard, so reserve() should not pay a DELETE
   * on every enqueue during a hot ingest burst.
   */
  readonly staleCleanupIntervalMs?: number;
}

export class CloudflareD1IngestAdmissionStateStore implements IngestAdmissionStateStore {
  private initialized: Promise<void> | null = null;
  private readonly staleReservationMs: number;
  private readonly staleCleanupIntervalMs: number;
  private readonly lastStaleCleanupByScope = new Map<string, number>();

  constructor(
    private readonly db: D1Database,
    private readonly projectOrganizations: ProjectOrganizationResolver,
    opts: CloudflareD1IngestAdmissionStateStoreOptions = {},
  ) {
    this.staleReservationMs = positiveInteger(
      opts.staleReservationMs,
      DEFAULT_STALE_RESERVATION_MS,
    );
    this.staleCleanupIntervalMs = nonNegativeInteger(
      opts.staleCleanupIntervalMs,
      DEFAULT_STALE_CLEANUP_INTERVAL_MS,
    );
  }

  async getPendingJobs(input: {
    projectId: string;
    signal: IngestSignal;
    nowMs: number;
  }): Promise<number> {
    await this.ensureTable();
    await this.maybeReleaseStaleReservations(input.projectId, input.signal, input.nowMs);
    return this.countPendingJobs(input.projectId, input.signal);
  }

  async reserve(input: {
    job: IngestJob;
    maxPendingJobs: number;
    nowMs: number;
  }): Promise<IngestBackpressureStatus> {
    await this.ensureTable();
    await this.maybeReleaseStaleReservations(input.job.projectId, input.job.signal, input.nowMs);
    const inserted = await this.db
      .prepare(
        `INSERT INTO ${TABLE_NAME} (job_id, org_id, project_id, signal, reserved_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?5
         WHERE (
           SELECT COUNT(*)
           FROM ${TABLE_NAME}
             WHERE org_id = ?2 AND project_id = ?3 AND signal = ?4
         ) < ?6
         ON CONFLICT(job_id) DO NOTHING
         RETURNING (
           SELECT COUNT(*)
           FROM ${TABLE_NAME}
             WHERE org_id = ?2 AND project_id = ?3 AND signal = ?4
         ) AS pendingJobs`,
      )
      .bind(
        input.job.id,
        input.job.organizationId,
        input.job.projectId,
        input.job.signal,
        input.nowMs,
        input.maxPendingJobs,
      )
      .first<{ pendingJobs: number | string }>();

    if (inserted) {
      return {
        isBackpressured: false,
        pendingJobs: Number(inserted.pendingJobs ?? 0),
        maxPendingJobs: input.maxPendingJobs,
      };
    }

    const reservation = await this.readReservationStatus(input.job);
    const isBackpressured = !reservation.hasReservation;
    return {
      isBackpressured,
      ...(isBackpressured
        ? { reason: `ingest queue has ${reservation.pendingJobs} pending/in-flight jobs` }
        : {}),
      pendingJobs: reservation.pendingJobs,
      maxPendingJobs: input.maxPendingJobs,
      ...(isBackpressured ? { retryAfterMs: 1_000 } : {}),
    };
  }

  async release(input: {
    job: Pick<IngestJob, 'id' | 'projectId' | 'signal'>;
    nowMs: number;
  }): Promise<void> {
    await this.releaseMany({ jobs: [input.job], nowMs: input.nowMs });
  }

  async releaseMany(input: {
    jobs: readonly Pick<IngestJob, 'id' | 'projectId' | 'signal'>[];
    nowMs: number;
  }): Promise<void> {
    void input.nowMs;
    const jobIds = [...new Set(input.jobs.map((job) => job.id).filter(Boolean))];
    if (jobIds.length === 0) return;
    await this.ensureTable();
    for (let offset = 0; offset < jobIds.length; offset += RELEASE_BATCH_SIZE) {
      const batch = jobIds.slice(offset, offset + RELEASE_BATCH_SIZE);
      const placeholders = batch.map((_, index) => `?${index + 1}`).join(', ');
      await this.db
        .prepare(`DELETE FROM ${TABLE_NAME} WHERE job_id IN (${placeholders})`)
        .bind(...batch)
        .run();
    }
  }

  private organizationIdForProject(projectId: string): Promise<string> {
    return this.projectOrganizations.resolveOrganizationId(projectId);
  }

  private async ensureTable(): Promise<void> {
    this.initialized ??= this.createTable();
    await this.initialized;
  }

  private async createTable(): Promise<void> {
    await this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
          job_id TEXT PRIMARY KEY NOT NULL,
          org_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          signal TEXT NOT NULL,
          reserved_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      )
      .run();
    await this.db
      .prepare(
        `CREATE INDEX IF NOT EXISTS idx_ingest_admission_state_project
           ON ${TABLE_NAME} (org_id, project_id, signal)`,
      )
      .run();
    await this.db
      .prepare(
        `CREATE INDEX IF NOT EXISTS idx_ingest_admission_state_stale
             ON ${TABLE_NAME} (org_id, project_id, signal, updated_at)`,
      )
      .run();
  }

  private async maybeReleaseStaleReservations(
    projectId: string,
    signal: IngestSignal,
    nowMs: number,
  ): Promise<void> {
    const cutoffMs = nowMs - this.staleReservationMs;
    if (!Number.isFinite(cutoffMs) || cutoffMs <= 0) return;
    const scope = admissionScopeKey(projectId, signal);
    const lastCleanupMs = this.lastStaleCleanupByScope.get(scope);
    if (lastCleanupMs !== undefined && nowMs - lastCleanupMs < this.staleCleanupIntervalMs) {
      return;
    }
    await this.db
      .prepare(
        `DELETE FROM ${TABLE_NAME}
         WHERE org_id = ?1 AND project_id = ?2 AND signal = ?3 AND updated_at < ?4`,
      )
      .bind(await this.organizationIdForProject(projectId), projectId, signal, cutoffMs)
      .run();
    this.lastStaleCleanupByScope.set(scope, nowMs);
  }

  private async readReservationStatus(
    job: Pick<IngestJob, 'id' | 'projectId' | 'signal'>,
  ): Promise<{
    pendingJobs: number;
    hasReservation: boolean;
  }> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS pendingJobs,
                  COALESCE(SUM(CASE WHEN job_id = ?1 THEN 1 ELSE 0 END), 0) AS reservationCount
           FROM ${TABLE_NAME}
             WHERE org_id = ?2 AND project_id = ?3 AND signal = ?4`,
      )
      .bind(job.id, await this.organizationIdForProject(job.projectId), job.projectId, job.signal)
      .first<{ pendingJobs: number; reservationCount: number | string | null }>();
    const reservationCount = Number(row?.reservationCount ?? 0);
    return {
      pendingJobs: Number(row?.pendingJobs ?? 0),
      hasReservation: Number.isFinite(reservationCount) && reservationCount > 0,
    };
  }

  private async countPendingJobs(projectId: string, signal: IngestSignal): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS pendingJobs
         FROM ${TABLE_NAME}
           WHERE org_id = ?1 AND project_id = ?2 AND signal = ?3`,
      )
      .bind(await this.organizationIdForProject(projectId), projectId, signal)
      .first<{ pendingJobs: number }>();
    return Number(row?.pendingJobs ?? 0);
  }
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    return fallback;
  }
  return value;
}

function admissionScopeKey(projectId: string, signal: IngestSignal): string {
  return `${projectId}\0${signal}`;
}
