import type { RequestContext } from '@provon/auth/request-context';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GuardrailDecisionRequest } from '@provon/guardrails/model-call';

/**
 * Gateway-backed chat port used by analysis-side features (diagnostics) to
 * invoke a model without depending on the Gateway runtime implementation.
 */
export interface GatewayModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * The trace a model-review call belongs to. When present, the Gateway collects
 * the call's spans for the caller to attach to that trace instead of storing a
 * standalone trace; `parentSpanId` is the span the review ran under.
 */
export interface GatewayModelTraceContext {
  traceId: string;
  parentSpanId: string;
  /** Stable purpose recorded on the collected spans. */
  purpose: 'guardrail' | 'memory';
}

export interface GatewayModelChatInput {
  requestContext: RequestContext;
  messages: readonly GatewayModelMessage[];
  model: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  trace?: GatewayModelTraceContext;
}

export interface GatewayModelChatResult {
  content: string;
  modelName: string | null;
  requestId: string;
  raw: string;
  /** Spans collected when {@link GatewayModelChatInput.trace} was provided. */
  traceSpans?: readonly OTelSpan[];
}

/** How a checker call projects a decision model's named answers into `content`. */
export type GatewayModelDecisionAnswerProjection = 'guardrail-verdict' | 'named-answers';

/** A guardrail checker call that may be served by a text or decision model. */
export interface GatewayModelDecisionInput extends GatewayModelChatInput {
  /** Typed questions used when the resolved model is a decision model. */
  decision?: GuardrailDecisionRequest;
  /**
   * Chooses the `content` projection for a decision model. The default
   * `guardrail-verdict` reads the request's verdict/category answer keys; a
   * caller with its own decision shape asks for `named-answers` and reads the
   * result's `answers` directly.
   */
  answerProjection?: GatewayModelDecisionAnswerProjection;
}

/**
 * Result of a checker call. When a decision model served it, `answers` carries
 * the provider's named answers verbatim so each caller (guardrails, diagnostics)
 * can project them onto its own decision contract.
 */
export interface GatewayModelDecisionResult extends GatewayModelChatResult {
  answers?: Record<string, unknown>;
}

export interface GatewayModelClient {
  chat(input: GatewayModelChatInput): Promise<GatewayModelChatResult>;
  /**
   * Invokes the configured guardrail checker. Decision models answer the typed
   * `decision` questions; text models use `messages`. An empty model selects
   * the project's default decision model.
   */
  decide(input: GatewayModelDecisionInput): Promise<GatewayModelDecisionResult>;
  /** The project's default checker model: its first ready decision model. */
  resolveDefaultDecisionModel(requestContext: RequestContext): Promise<string | null>;
}
