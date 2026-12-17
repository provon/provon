import type { AgentToolEvidence } from '@provon/guardrails/types';
import { parseToolCallPreRequest } from './tool-call-pre-request.js';
import type {
  ConversationSettledEvalRequest,
  EvalParseError,
  EvalParseResult,
  ToolCallPreEvalRequest,
} from './eval-types.js';

const FORBIDDEN_SELECTOR_FIELDS = new Set([
  'projectId',
  'targets',
  'owners',
  'ruleIds',
  'rule_ids',
]);

const MAX_CONVERSATION_ID_CHARS = 256;
const MAX_TRACE_IDS = 500;

export function parseEvalRequest(body: unknown): EvalParseResult {
  if (!isRecord(body)) return fail('request body must be a JSON object');

  for (const field of FORBIDDEN_SELECTOR_FIELDS) {
    if (field in body) {
      return fail(
        `${field} is not accepted; the stage and project rules determine evaluation scope`,
        field,
      );
    }
  }

  if (body.stage === 'tool_call_pre') return parseToolCallPre(body);
  if (body.stage === 'conversation_settled') return parseConversationSettled(body);
  return fail('stage must be tool_call_pre or conversation_settled', 'stage');
}

function parseToolCallPre(body: Record<string, unknown>): EvalParseResult {
  const parsed = parseToolCallPreRequest(body);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const { pendingToolCall, ...evidence } = parsed.value;
  const value: ToolCallPreEvalRequest = {
    ...evidence,
    stage: 'tool_call_pre',
    toolCall: pendingToolCall,
  };
  return { ok: true, value };
}

/**
 * Projects the canonical wire request onto the closed `AgentToolEvidence`
 * consumed by the guard kernel. The wire-only `stage` discriminator and the
 * camelCase `toolCall` alias must not leak into the evidence object.
 */
export function toToolCallPreEvidence(request: ToolCallPreEvalRequest): AgentToolEvidence {
  const { stage: _stage, toolCall, ...evidence } = request;
  return { ...evidence, pendingToolCall: toolCall };
}

function parseConversationSettled(body: Record<string, unknown>): EvalParseResult {
  if (typeof body.conversationId !== 'string' || !body.conversationId.trim()) {
    return fail('conversationId is required and must be a non-empty string', 'conversationId');
  }
  const conversationId = body.conversationId.trim();
  if (conversationId.length > MAX_CONVERSATION_ID_CHARS) {
    return fail(
      `conversationId must be at most ${MAX_CONVERSATION_ID_CHARS} characters`,
      'conversationId',
    );
  }

  let traceIds: readonly string[] | undefined;
  if (body.traceIds !== undefined) {
    if (
      !Array.isArray(body.traceIds) ||
      body.traceIds.length > MAX_TRACE_IDS ||
      body.traceIds.some((id) => typeof id !== 'string' || !id.trim())
    ) {
      return fail(
        `traceIds must be an array of at most ${MAX_TRACE_IDS} non-empty strings`,
        'traceIds',
      );
    }
    traceIds = [...new Set((body.traceIds as string[]).map((id) => id.trim()))];
  }

  const value: ConversationSettledEvalRequest = {
    stage: 'conversation_settled',
    conversationId,
    ...(traceIds ? { traceIds } : {}),
  };
  return { ok: true, value };
}

function fail(message: string, field?: string): EvalParseResult {
  const error: EvalParseError = { message, ...(field ? { field } : {}) };
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
