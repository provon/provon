import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayUpstreamAuthType } from '../providers/types.js';
import type { GatewayTargetAvailability } from '../routing/target-state.js';
import type { GatewayUpstream } from '../routing/types.js';
import type { NormalizedTokenUsage, GatewayModelCreditReservationRef } from '../usage/types.js';

/**
 * One concrete attempt against a resolved upstream, plus the prepared request
 * and result that surround it. Routing decides *which* upstream; these shapes
 * describe the attempt itself.
 */
export interface GatewayAttempt {
  index: number;
  source: string;
  authType: GatewayUpstreamAuthType;
  provider: string;
  upstream: GatewayUpstream;
  requestedModel: string | null;
  gatewayModel: string | null;
  upstreamModel: string | null;
  path: string;
  priority: number;
  /** Stable key identifying this upstream target for circuit breaker state. */
  circuitKey: string;
  runtimeAvailability?: GatewayTargetAvailability;
  /** Set by the provider adapter after mapResponse: normalized usage for settlement. */
  runtimeUsage?: NormalizedTokenUsage;
  /** Set by the provider adapter after mapResponse: parsed response body for completed-replay. */
  runtimeResponseBody?: unknown;
}

export interface GatewayPreparedRequest {
  url: string;
  headers: Headers;
  bodyText: string;
  body?: BodyInit;
  responseShape: string;
}

export interface GatewayAttemptResult {
  response: Response;
  attempt: GatewayAttempt;
  upstreamUrl: string;
  responseShape: string;
  attemptSpans: OTelSpan[];
  modelCreditReservation?: GatewayModelCreditReservationRef;
}
