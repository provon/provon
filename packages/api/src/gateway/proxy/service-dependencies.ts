import type { TelemetrySpanMetering } from '../../bindings/telemetry-metering.js';
import type { ModelCreditReservationPluginDeps } from '../plugins/model-credit-reservation.js';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import type { AuthResolver } from '@provon/auth/resolver';
import type { BlobStore } from '@provon/observability/blob-store';
import type { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import type { CircuitBreakerStore } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayRoutingResolver } from '@provon/gateway/routing/resolve';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import type { KeyedPseudonymKey } from '@provon/guardrails/sensitive/pseudonym';
import type { GatewayTargetStateStore } from '@provon/gateway/routing/target-state';
import type {
  GatewayProjectRuntimeResolver,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type {
  GatewayUsageLimitStore,
  GatewayUsageEventPublisher,
} from '@provon/gateway/usage/limits';
import type { ModelPricingStore } from '@provon/model-pricing/types';
import type { GatewayModelClient } from '../runtime/model-invoker.js';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { TraceStore } from '@provon/observability/trace/store';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { GatewayTelemetrySink } from '../telemetry-sink.js';

/** Main service business composition; not part of the narrow HTTP export. */
export interface GatewayServiceRoutesOptions {
  telemetryMetering?: TelemetrySpanMetering;
  traceStore?: TraceStore;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  projectActivationStore?: ProjectActivationStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  authResolver?: AuthResolver;
  upstreamResolver: GatewayUpstreamResolver;
  modelPricingStore?: ModelPricingStore;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  routingResolver?: GatewayRoutingResolver;
  modelUsageHook?: GatewayModelUsageHook;
  usageLimitStore?: GatewayUsageLimitStore;
  usageEventPublisher?: GatewayUsageEventPublisher;
  circuitBreakerStore?: CircuitBreakerStore;
  targetStateStore?: GatewayTargetStateStore;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
  blobStore?: BlobStore;
  modelInvoker?: GatewayModelClient;
  fetchImpl?: typeof fetch;
  maxBodyBytes?: number;
  maxJsonBodyBytes?: number;
  maxResponseCaptureBytes?: number;
  gatewayRequestTimeoutMs?: number;
  previewBytes?: number;
  now?: () => number;
  generateRequestId?: () => string;
  runBackgroundTask?: (task: Promise<void>) => void;
  plugins?: GatewayPluginConfig[];
  /**
   * Versioned deployment HMAC key backing `redactionMode:
   * 'pseudonymization'`. Required when any data-protection rule selects that
   * mode; the gateway fails closed rather than emitting weak/non-deterministic
   * replacements without it. The `id` is rendered in every surrogate prefix.
   */
  pseudonymizationKeys?: {
    primary: KeyedPseudonymKey;
  };
  managedProvider?: ManagedProviderProject;
  modelCreditReservationDeps?: ModelCreditReservationPluginDeps;
}

export interface GatewayServiceRequestInput {
  opts: GatewayServiceRoutesOptions;
  authResolver: AuthResolver;
  executor: GatewayAttemptExecutor;
  now: () => number;
  generateRequestId: () => string;
  maxBodyBytes: number;
  maxJsonBodyBytes: number;
  maxResponseCaptureBytes: number;
  gatewayRequestTimeoutMs: number;
  previewBytes: number;
  runBackgroundTask: (task: Promise<void>) => void;
  path: string;
  request: Request;
}
