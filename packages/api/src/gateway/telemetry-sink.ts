import type { GatewayTelemetryInput } from '@provon/gateway/telemetry/types';
import type { OTelSpan } from '@provon/telemetry-schema';

export interface GatewayTelemetrySinkWrite {
  /** Selected external Gateway capture, or service-owned internal inference. */
  origin: 'gateway' | 'internal';
  organizationId: string;
  telemetry: GatewayTelemetryInput;
  attemptSpans: OTelSpan[];
}

export interface GatewayTelemetrySink {
  write(input: GatewayTelemetrySinkWrite): Promise<void>;
}
