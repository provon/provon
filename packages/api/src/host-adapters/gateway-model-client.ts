import type { RequestContext } from '@provon/auth/request-context';
import type { GuardrailDecisionRequest } from '@provon/guardrails/model-call';

/**
 * Gateway-backed chat port used by analysis-side features (diagnostics) to
 * invoke a model without depending on the Gateway runtime implementation.
 */
export interface GatewayModelMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GatewayModelChatInput {
  requestContext: RequestContext;
  messages: readonly GatewayModelMessage[];
  model: string;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface GatewayModelChatResult {
  content: string;
  modelName: string | null;
  requestId: string;
  raw: string;
}

/** A guardrail checker call that may be served by a text or decision model. */
export interface GatewayModelDecisionInput extends GatewayModelChatInput {
  /** Typed questions used when the resolved model is a decision model. */
  decision?: GuardrailDecisionRequest;
}

export interface GatewayModelClient {
  chat(input: GatewayModelChatInput): Promise<GatewayModelChatResult>;
  /**
   * Invokes the configured guardrail checker. Decision models answer the typed
   * `decision` questions; text models use `messages`. An empty model selects
   * the project's default decision model.
   */
  decide(input: GatewayModelDecisionInput): Promise<GatewayModelChatResult>;
  /** The project's default checker model: its first ready decision model. */
  resolveDefaultDecisionModel(requestContext: RequestContext): Promise<string | null>;
}
