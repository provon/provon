import type { TelemetryIngestMetering } from '@provon/api/bindings/telemetry-metering';
import type { TelemetryPipelineEnv } from '../env.js';

/**
 * Lightweight, dependency-free registration seam for external OTel ingest
 * metering. The neutral package never imports a commercial adapter; a private
 * deployment entry registers a factory here during module load. The pipeline
 * composition consults registered factories before falling back to its neutral
 * D1 recorder, so a commercial adapter owns the single wallet debit path while
 * public/neutral deployments keep their existing behavior unchanged.
 */
export type TelemetryIngestMeteringFactory = (
  env: TelemetryPipelineEnv,
) => TelemetryIngestMetering | undefined;

const ingestMeteringFactories: TelemetryIngestMeteringFactory[] = [];

export function registerTelemetryIngestMeteringFactory(
  factory: TelemetryIngestMeteringFactory,
): void {
  ingestMeteringFactories.push(factory);
}

/**
 * Returns the first adapter a registered factory provides, or undefined when
 * no factory applies. The caller owns the neutral default recorder fallback so
 * this registry stays free of storage/bundle dependencies.
 */
export function resolveRegisteredIngestMetering(
  env: TelemetryPipelineEnv,
): TelemetryIngestMetering | undefined {
  for (const factory of ingestMeteringFactories) {
    const adapter = factory(env);
    if (adapter) return adapter;
  }
  return undefined;
}
