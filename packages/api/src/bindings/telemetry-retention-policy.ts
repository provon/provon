/**
 * Neutral retention seam shared by the public community Worker and the private
 * commercial SaaS deployment.
 *
 * Community deployments ship `COMMUNITY_TELEMETRY_RETENTION_POLICY`, which never
 * deletes telemetry rows: retention pruning is limited to soft-deleted project
 * metadata and their expired blob objects. Commercial plan windows and Iceberg
 * warehouse purge delegates are injected through this interface; the neutral
 * runner owns scheduling, batching and failure accounting but never encodes a
 * commercial plan tier.
 */

export type TelemetryRetentionCategory = 'spans' | 'logs' | 'metrics' | 'data_events';

export interface TelemetryWarehousePurgeRequest {
  readonly organizationId: string;
  /** Inclusive lower-bound window: rows older than this epoch are eligible. */
  readonly beforeMs: number;
  readonly category: TelemetryRetentionCategory;
  readonly nowMs: number;
}

export interface TelemetryWarehousePurgeResult {
  readonly deletedRows: number;
  readonly deletedDataFiles?: number;
}

export interface TelemetryRetentionPolicy {
  /**
   * Returns the retention window in milliseconds for a category, or `undefined`
   * when the deployment keeps that category indefinitely (community default).
   */
  resolveTelemetryRetentionWindowMs?(input: {
    readonly organizationId: string;
    readonly category: TelemetryRetentionCategory;
    readonly nowMs: number;
  }): number | undefined;

  /**
   * Optional warehouse-side (Iceberg / Basin Catalog) purge delegate. The
   * neutral runner invokes it per organization per category when supplied; the
   * delegate owns catalog credentials and plan-tier eligibility.
   */
  purgeWarehouseOrganization?(
    request: TelemetryWarehousePurgeRequest,
  ): Promise<TelemetryWarehousePurgeResult>;
}

/**
 * Community policy: no row-level deletion, no warehouse purge. Blob pruning and
 * soft-deleted project cleanup remain handled by the neutral retention job itself.
 */
export const COMMUNITY_TELEMETRY_RETENTION_POLICY: TelemetryRetentionPolicy = Object.freeze(
  {},
) satisfies TelemetryRetentionPolicy;

export function resolveTelemetryRetentionWindowMs(
  policy: TelemetryRetentionPolicy | undefined,
  input: Parameters<NonNullable<TelemetryRetentionPolicy['resolveTelemetryRetentionWindowMs']>>[0],
): number | undefined {
  return policy?.resolveTelemetryRetentionWindowMs?.(input);
}
