import type { AgentToolEvidence, PendingToolAction } from '@provon/guardrails/types';
import type {
  GuardrailEvaluationMode,
  GuardrailEvaluationStatus,
  ToolCallDecision,
} from './tool-call-decision.js';

export const EVAL_STAGES = ['tool_call_pre', 'conversation_settled'] as const;

export type EvalStage = (typeof EVAL_STAGES)[number];

export interface ToolCallPreEvalRequest extends Omit<AgentToolEvidence, 'pendingToolCall'> {
  stage: 'tool_call_pre';
  toolCall: PendingToolAction;
}

export interface ConversationSettledEvalRequest {
  stage: 'conversation_settled';
  conversationId: string;
  traceIds?: readonly string[];
}

export type EvalRequest = ToolCallPreEvalRequest | ConversationSettledEvalRequest;

export type EvalParseResult =
  | { ok: true; value: EvalRequest }
  | { ok: false; error: EvalParseError };

export interface EvalParseError {
  field?: string;
  message: string;
}

export interface EvalAssessment {
  outcome: string;
  riskLevel: string;
  userAuthorization: string;
  pDeny: number;
  rationale: string;
}

export interface EvalRuleDetail {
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

export interface EvalFailure {
  kind: string;
  retryable: boolean;
  message: string;
}

export interface ToolCallPreEvalResponse {
  evaluationId: string;
  stage: 'tool_call_pre';
  status: GuardrailEvaluationStatus;
  decision: ToolCallDecision;
  mode: GuardrailEvaluationMode;
  callId: string;
  actionHash: string;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  decisionSource: 'rule' | 'model' | 'fallback' | 'none';
  assessment: EvalAssessment | null;
  rule: EvalRuleDetail | null;
  reason: string | null;
  failure: EvalFailure | null;
  durationMs: number;
  notEvaluatedReason?: string;
}

export interface ConversationSettledEvalResponse {
  evaluationId: string | null;
  stage: 'conversation_settled';
  status: 'accepted';
  conversationId: string;
  runId: string | null;
  revision: string | null;
  enabledRules: number;
  runsCreated: number;
  deduplicated: boolean;
}

export type EvalResponse = ToolCallPreEvalResponse | ConversationSettledEvalResponse;
