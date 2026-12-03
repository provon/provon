/**
 * Neutral usage-fact taxonomy. Meters describe what an event counted; the
 * commercial wallet pools (included allowances, prepaid balance) belong to the
 * private SaaS repository and must not be re-exported here.
 */
export const USAGE_METERS = [
  'gateway_requests',
  'telemetry_records',
  'diagnosis_runs',
  'model_tokens',
  'storage_byte_days',
] as const;

export type UsageMeter = (typeof USAGE_METERS)[number];

export interface MeteredUsageSummary {
  usageByMeter: Record<UsageMeter, number>;
}

export function emptyMeteredUsageSummary(): MeteredUsageSummary {
  return {
    usageByMeter: {
      gateway_requests: 0,
      telemetry_records: 0,
      diagnosis_runs: 0,
      model_tokens: 0,
      storage_byte_days: 0,
    },
  };
}
