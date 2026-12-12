import type { GatewayTelemetryInput } from '@provon/gateway/telemetry/types';
import type { OTelSpan } from '@provon/telemetry-schema';

export interface GatewayTelemetrySinkWrite {
  /** Selected external Gateway capture, or service-owned internal inference. */
  origin: 'gateway' | 'internal';
  organizationId: string;
  telemetry: GatewayTelemetryInput;
  attemptSpans: OTelSpan[];
  /** Already-normalized spans appended to the request trace (model reviews). */
  extraSpans?: readonly OTelSpan[];
}

export interface GatewayTelemetrySink {
  write(input: GatewayTelemetrySinkWrite): Promise<void>;
}
