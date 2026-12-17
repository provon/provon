import type { RequestContext } from '@provon/auth/request-context';
import type { UsageCostBreakdown } from '@provon/model-pricing/types';
import type { AttributeValue, JsonValue, SpanEvent } from '@provon/telemetry-schema';
import type { GatewayErrorClassification } from '../attempt/error-classification.js';
import type {
  GatewayProviderCredentialSnapshot,
  GatewayProviderKeySnapshot,
} from '../providers/keys.js';
import type { GatewayUpstreamAuthType } from '../providers/types.js';
import type { GatewayTraceCaptureConfig } from './trace-capture.js';
import type { GatewayUsage } from '../usage/types.js';

/**
 * Runtime observability settings for one project: what to capture and how to
 * evaluate it. This is a projection of integration config, not stored config.
 * Capability-owned slices (for example guardrails) are composed by the API layer
 * and never typed here, so gateway stays independent of those domains.
 */
export interface GatewayObservabilitySettings {
  traceCapture?: GatewayTraceCaptureConfig;
}

/**
 * Wire-level request and response facts captured for one gateway exchange.
 * These are telemetry shapes: they describe what was observed, never the
 * configuration that produced it.
 */
export interface GatewayRequestSummary {
  id: string;
  /** Resolved OTel trace_id. Falls back from x-otel-trace-id → x-otel-gen-ai-conversation-id → id. */
  traceId: string;
  /**
   * Span that parents this request's SERVER span, rooting a trace that spans
   * several requests. Null when the trace is exactly this request, which already
   * has a root of its own.
   */
  traceRootSpanId?: string | null;
  project: string;
  actorType: RequestContext['actor']['type'];
  actorUserId?: string | null;
  actorApiKeyId?: string | null;
  provider: string;
  upstreamProvider: string;
  upstreamAuthType: GatewayUpstreamAuthType;
  target?: GatewayProviderKeySnapshot | null;
  credential?: GatewayProviderCredentialSnapshot | null;
  method: string;
  path: string;
  upstreamUrl: string;
  requestModel?: string | null;
  stream: boolean;
  bodySizeBytes: number;
  bodyPreview?: string | null;
  bodyAttachment?: GatewayTraceBodyAttachment | null;
  contextAttributes?: Record<string, AttributeValue>;
  genAI?: GatewayRequestGenAI;
  /**
   * Action tokens produced by capability checks for this exchange (for
   * example policy decisions from a guardrail plugin). Gateway only matches
   * these opaque strings for capture filtering; the rich decision shapes and
   * their vocabulary stay in the owning capability.
   */
  decisionActions?: readonly string[];
  /**
   * Stable capability rule identifiers that produced decisions on this
   * exchange (for example guardrail plugin ids). Gateway only matches these
   * opaque strings for rule-scoped capture filtering.
   */
  decisionRuleIds?: readonly string[];
  /**
   * Capability-owned span attributes/events already projected into the neutral
   * telemetry shape (for example guardrail attributes and match/check events).
   * This is plain serializable data: the summary crosses durable boundaries
   * (the Node libSQL queue JSON-persists the whole write and rebuilds spans in
   * a worker), so a live projection function cannot live on the summary. The API
   * composition layer materializes the projection at finalization, after
   * background audits settle and with the final end timestamp.
   */
  telemetryContribution?: GatewayTelemetryContribution;
}

export interface GatewayTraceBodyAttachment {
  contentType: string;
  content: string;
  source: 'request_body' | 'response_body';
}

export interface GatewayRequestGenAI {
  choiceCount?: number | null;
  seed?: number | null;
  frequencyPenalty?: number | null;
  maxTokens?: number | null;
  presencePenalty?: number | null;
  stopSequences?: string[] | null;
  temperature?: number | null;
  topK?: number | null;
  topP?: number | null;
  encodingFormats?: string[] | null;
  inputMessages?: JsonValue | null;
  systemInstructions?: JsonValue | null;
  toolDefinitions?: JsonValue | null;
}

export interface GatewayResponseSummary {
  status: number;
  responseModel?: string | null;
  responseId?: string | null;
  finishReasons?: string[] | null;
  usage?: GatewayUsage;
  bodySizeBytes: number;
  bodyPreview?: string | null;
  bodyAttachment?: GatewayTraceBodyAttachment | null;
  ttftMs?: number | null;
  durationMs: number;
  errorType?: string | null;
  errorClassification?: GatewayErrorClassification | null;
  genAI?: GatewayResponseGenAI;
}

export interface GatewayResponseGenAI {
  outputMessages?: JsonValue | null;
}

export interface GatewayTelemetryContribution {
  attributes?: Record<string, AttributeValue>;
  events?: SpanEvent[];
}

export interface GatewayTelemetryInput {
  request: GatewayRequestSummary;
  response: GatewayResponseSummary;
  startedAtMs: number;
  endedAtMs: number;
  cost: UsageCostBreakdown;
}
