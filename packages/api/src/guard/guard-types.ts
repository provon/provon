import type { ToolCallPreEnvelope } from './tool-call-pre-request.js';
import type {
  GuardrailEvaluationMode,
  GuardrailEvaluationStatus,
  ToolCallDecision,
} from './tool-call-decision.js';

/**
 * The `POST /v1/guard` request is the incremental tool-call envelope itself.
 * The endpoint is the synchronous pre-tool decision boundary, so there is no
 * stage discriminator: every request is evaluated as one pending tool call.
 */
export type GuardDecisionRequest = ToolCallPreEnvelope;

export type GuardParseResult =
  | { ok: true; value: GuardDecisionRequest }
  | { ok: false; error: GuardParseError };

export interface GuardParseError {
  field?: string;
  message: string;
}

export interface GuardAssessment {
  outcome: string;
  riskLevel: string;
  userAuthorization: string;
  pDeny: number;
  rationale: string;
}

export interface GuardRuleDetail {
  pluginId: string;
  policyId?: string;
  action: string;
  direction: 'output';
  category?: string;
  metric?: string;
  value?: number;
  limit?: number;
  reason?: string;
  location?: { path: string; start?: number; end?: number };
}

export interface GuardFailure {
  kind: string;
  retryable: boolean;
  message: string;
}

export interface GuardDecisionResponse {
  evaluationId: string;
  status: GuardrailEvaluationStatus;
  /** Opaque watermark the client echoes as `cursor` on its next delta. */
  cursor: string | null;
  decision: ToolCallDecision;
  mode: GuardrailEvaluationMode;
  callId: string;
  actionHash: string;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  decisionSource: 'rule' | 'model' | 'fallback' | 'none';
  assessment: GuardAssessment | null;
  rule: GuardRuleDetail | null;
  reason: string | null;
  failure: GuardFailure | null;
  durationMs: number;
  notEvaluatedReason?: string;
}
