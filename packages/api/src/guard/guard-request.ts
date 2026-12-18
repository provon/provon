import type { AgentToolEvidence, ToolCallConversation } from '@provon/guardrails/types';
import { parseToolCallPreRequest, type ToolCallPreEnvelope } from './tool-call-pre-request.js';
import type { GuardParseError, GuardParseResult } from './guard-types.js';

/**
 * Parses the `POST /v1/guard` body. The guard endpoint has one contract —
 * the incremental pending-tool-call envelope — so there is no stage dispatch.
 */
export function parseGuardRequest(body: unknown): GuardParseResult {
  if (!isRecord(body)) return fail('request body must be a JSON object');

  for (const field of REMOVED_FIELDS) {
    if (field in body) {
      return fail(
        `'${field}' is no longer part of the guard request; POST /v1/guard always decides the pending tool call`,
        field,
      );
    }
  }

  const parsed = parseToolCallPreRequest(body);
  if (!parsed.ok) return { ok: false, error: parsed.error as GuardParseError };
  return { ok: true, value: parsed.value };
}

/**
 * Assemble the guard-kernel evidence from the parsed incremental envelope and
 * the conversation window merged by the route (persisted trace + request delta).
 */
export function buildToolCallEvidence(
  envelope: ToolCallPreEnvelope,
  conversation: ToolCallConversation,
): AgentToolEvidence {
  return {
    ...(envelope.source ? { source: envelope.source } : {}),
    conversationId: envelope.conversationId,
    conversation,
    pendingToolCall: envelope.pendingToolCall,
    runtime: envelope.runtime,
    agent: envelope.agent,
    workspace: envelope.workspace,
    projectInstructions: envelope.projectInstructions,
  };
}

/**
 * Fields the unified eval endpoint used to dispatch scope. The guard route
 * derives project from the key/path and only ever reviews one tool call, so
 * these selectors are rejected rather than silently ignored.
 */
const REMOVED_FIELDS = new Set(['stage', 'projectId', 'targets', 'owners', 'ruleIds', 'rule_ids']);

function fail(message: string, field?: string): GuardParseResult {
  const error: GuardParseError = { message, ...(field ? { field } : {}) };
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
