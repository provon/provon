import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { Logger, PreToolDecision, ToolExecution } from './dsh-types.js';
import type { GuardEvaluation, GuardRequest, ProvonClient } from './client.js';
import { isAuthorizationError, isPayloadTooLargeError } from './client.js';
import type { ConversationDelta } from './conversation-window.js';
import { boundReason, errorMessage } from './content.js';
import type { ResolvedConfig } from './config.js';
import { guardAttributes, guardEvents, type GuardDecisionRecord } from './guard-record.js';
import { spanIdFor, traceIdFor } from './ids.js';
import { makeSpan } from './otel.js';
import {
  askToolAnswerReason,
  buildAskQuestionRequest,
  isAskUserQuestionTool,
} from './questions.js';

export interface LastGuardDecision {
  at: number;
  tool: string;
  decision: 'allow' | 'deny' | 'ask' | 'error';
  reason: string | null;
  rule?: string;
}

export interface GuardHost {
  readonly config: ResolvedConfig;
  readonly logger: Logger;
  readonly client: ProvonClient | null;
  readonly canSend: boolean;
  /** Attach the decision to the active turn; returns false when no turn trace exists. */
  recordGuard(exec: ToolExecution, task: Promise<GuardDecisionRecord>): void;
  recordLastDecision(decision: LastGuardDecision): void;
  sessionCwd(sessionId?: string): string | undefined;
  /**
   * Stable conversation identity shared with OTLP `gen_ai.conversation.id`
   * (the root session id; a subagent reuses its parent's).
   */
  conversationIdFor?(sessionId?: string): string | undefined;
  /** New transcript entries since the last acknowledged send, with its cursor. */
  deltaFor?(sessionId?: string): ConversationDelta | null;
  /** Advance the send watermark and cache the cursor after an accepted eval. */
  acknowledgeDelta?(
    sessionId: string | undefined,
    delta: ConversationDelta,
    cursor: string | null,
  ): void;
  /** Active turn trace for the session, when a turn is open. */
  guardTrace?(sessionId?: string): { traceId: string; parentSpanId: string } | null;
  /** Drop the pending ask-user record after Provon answered it automatically. */
  forgetPendingQuestion?(sessionId: string | undefined, callId: string): void;
  markInvalidKey(): void;
}

/**
 * Synchronous tool boundary. Observe evaluates in the background and never
 * blocks; protect awaits one decision and maps failures through the configured
 * fail mode. Authorization failures always deny in protect because they are
 * configuration errors, not transient outages.
 *
 * Decisions are always attached to the turn trace by the host; the host falls
 * back to a standalone guard span only when no turn trace exists.
 */
export class ToolGuard {
  constructor(private readonly host: GuardHost) {}

  async handle(
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> {
    const { config, client } = this.host;
    if (!config.guardEnabled) return next();

    if (!client || !this.host.canSend) {
      if (config.mode === 'protect') {
        return deny(
          client
            ? 'Provon rejected the project API key. Set a default project key in Settings → Plugins → Provon.'
            : 'Provon is not connected. Set the project API key in Settings → Plugins → Provon.',
          'PROVON_GUARD_NOT_CONNECTED',
        );
      }
      return next();
    }

    const startedAt = Date.now();
    const cwd = this.resolveCwd(exec);
    const guardTrace = this.host.guardTrace?.(exec.agent?.id) ?? null;
    const sessionId = exec.agent?.id;
    // A question tool asks the team, not for permission: answer it from project
    // knowledge when Provon can, and otherwise fall through to the normal host
    // question flow (guard rules may still confirm or deny the call).
    if (config.mode === 'protect' && sessionId && isAskUserQuestionTool(exec.name)) {
      const answer = await this.tryAnswerQuestion(exec, sessionId, cwd);
      if (answer) {
        this.host.forgetPendingQuestion?.(sessionId, exec.callId);
        return deny(askToolAnswerReason(answer), 'PROVON_QUESTION_ANSWERED');
      }
    }
    const conversationId = this.host.conversationIdFor?.(sessionId) ?? sessionId;
    const delta = this.host.deltaFor?.(sessionId) ?? null;
    const request: GuardRequest = {
      toolName: exec.name,
      arguments: exec.arguments,
      // dsh always carries the session id on a tool execution; the fallback
      // keeps the required field bounded when a host omits agent identity.
      conversationId: conversationId ?? 'deepseek-harness',
      ...(delta?.cursor ? { cursor: delta.cursor } : {}),
      delta: delta?.entries ?? [],
      ...(delta ? { retainedUserInstructions: delta.retainedUserInstructions } : {}),
      ...(delta?.isCompacted ? { isCompacted: true } : {}),
      ...(exec.signal ? { signal: exec.signal } : {}),
      cwd,
      ...(guardTrace ? { trace: guardTrace } : {}),
    };

    const task = this.evaluate(exec, request, startedAt, cwd, sessionId, delta);
    this.host.recordGuard(exec, task);
    if (config.mode === 'observe') return next();

    const record = await task;
    if (record.decision === 'deny') {
      return deny(formatDenyReason(record), 'PROVON_GUARD_DENIED');
    }
    // `ask` is a first-class host decision: dsh shows its own confirmation flow.
    if (record.decision === 'ask') {
      return { kind: 'ask', reason: formatAskReason(record) };
    }
    if (record.decision === 'error') {
      if (record.authorization || record.payloadTooLarge || config.guardFailMode === 'closed') {
        return deny(failureReason(record), 'PROVON_GUARD_UNREACHABLE');
      }
      this.host.logger.warn(`Provon guard could not be reached; allowing ${exec.name}.`);
    }
    return next();
  }

  private async tryAnswerQuestion(
    exec: ToolExecution,
    sessionId: string,
    cwd: string | undefined,
  ): Promise<string | null> {
    const client = this.host.client;
    if (!client) return null;
    const request = buildAskQuestionRequest({
      sessionId,
      callId: exec.callId,
      toolArguments: exec.arguments,
      ...(cwd ? { cwd } : {}),
    });
    try {
      const result = await client.askQuestion({
        prompt: request.prompt,
        originRef: request.originRef,
        ...(request.context ? { context: request.context } : {}),
        ...(exec.signal ? { signal: exec.signal } : {}),
      });
      return result.outcome === 'answered' && result.answerText ? result.answerText : null;
    } catch (error) {
      if (isAuthorizationError(error)) this.host.markInvalidKey();
      this.host.logger.warn(
        `Provon question answer failed; asking the user instead: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private async evaluate(
    exec: ToolExecution,
    request: GuardRequest,
    startedAt: number,
    cwd: string,
    sessionId: string | undefined,
    delta: ConversationDelta | null,
  ): Promise<GuardDecisionRecord> {
    const client = this.host.client;
    if (!client) return failureRecord(new Error('Provon is not connected.'), startedAt, cwd);
    try {
      const evaluation = await client.evaluate(request);
      // Advance the watermark only once the server accepted the batch. A
      // thrown HTTP/network error leaves it pending so the next call replays
      // the same stable ids.
      if (delta) this.host.acknowledgeDelta?.(sessionId, delta, evaluation.cursor);
      const record = evaluationRecord(evaluation, startedAt, cwd);
      this.host.recordLastDecision(lastDecision(exec, record));
      return record;
    } catch (error) {
      if (isAuthorizationError(error)) this.host.markInvalidKey();
      const record = failureRecord(error, startedAt, cwd);
      this.host.recordLastDecision(lastDecision(exec, record));
      return record;
    }
  }

  private resolveCwd(exec: ToolExecution): string {
    return (
      this.host.sessionCwd(exec.agent?.id) ?? exec.agent?.session?.header?.cwd ?? process.cwd()
    );
  }
}

/** Fallback evidence when the session has no active turn trace. */
export function buildGuardFallbackSpan(input: {
  exec: ToolExecution;
  record: GuardDecisionRecord;
  resourceAttributes: Record<string, AttributeValue>;
  agent?: { id: string; name: string };
  conversationId?: string;
}): OTelSpan {
  const conversationId = input.conversationId ?? input.exec.agent?.id;
  const attributes: Record<string, AttributeValue> = {
    'provon.source': 'dsh-plugin',
    'provon.hook': 'PreToolUse',
    'provon.tool.name': input.exec.name,
    'provon.cwd': input.record.cwd,
    ...guardAttributes(input.record),
  };
  if (conversationId) attributes['gen_ai.conversation.id'] = conversationId;
  if (input.agent) {
    attributes['gen_ai.agent.id'] = input.agent.id;
    attributes['gen_ai.agent.name'] = input.agent.name;
  }

  return makeSpan({
    traceId: traceIdFor(['dsh-guard', conversationId ?? 'unknown', input.exec.callId]),
    spanId: spanIdFor(['dsh-guard', input.exec.callId]),
    name: 'provon.guard.tool_call',
    kind: 'INTERNAL',
    startMs: input.record.startedAt,
    endMs: input.record.at,
    status: input.record.decision === 'allow' ? 'OK' : 'ERROR',
    attributes,
    conversationId,
    resourceAttributes: input.resourceAttributes,
    events: guardEvents(input.record),
  });
}

function evaluationRecord(
  evaluation: GuardEvaluation,
  startedAt: number,
  cwd: string,
): GuardDecisionRecord {
  return {
    at: Date.now(),
    startedAt,
    decision: evaluation.decision,
    mode: evaluation.mode,
    matched: evaluation.matched,
    wouldBlock: evaluation.wouldBlock,
    wouldAsk: evaluation.wouldAsk,
    rule: evaluation.rule
      ? { pluginId: evaluation.rule.pluginId, action: evaluation.rule.action }
      : null,
    reason: evaluation.reason,
    failed: evaluation.status === 'failed' || evaluation.status === 'timed_out',
    authorization: false,
    payloadTooLarge: false,
    cwd,
  };
}

function failureRecord(error: unknown, startedAt: number, cwd: string): GuardDecisionRecord {
  return {
    at: Date.now(),
    startedAt,
    decision: 'error',
    mode: null,
    matched: false,
    wouldBlock: false,
    wouldAsk: false,
    rule: null,
    reason: errorMessage(error),
    failed: true,
    authorization: isAuthorizationError(error),
    payloadTooLarge: isPayloadTooLargeError(error),
    cwd,
  };
}

function lastDecision(exec: ToolExecution, record: GuardDecisionRecord): LastGuardDecision {
  return {
    at: record.at,
    tool: exec.name,
    decision: record.decision,
    reason: record.reason,
    ...(record.rule ? { rule: record.rule.pluginId } : {}),
  };
}

function formatDenyReason(record: GuardDecisionRecord): string {
  const reason = record.reason?.trim() || 'the project guardrail policy denied this call';
  const rule = record.rule ? ` (rule: ${record.rule.pluginId})` : '';
  return boundReason(`Blocked by Provon: ${reason}${rule}`);
}

function formatAskReason(record: GuardDecisionRecord): string {
  const reason = record.reason?.trim() || 'the project guardrail policy requires confirmation';
  return boundReason(`Provon confirmation required: ${reason}`);
}

function failureReason(record: GuardDecisionRecord): string {
  if (record.authorization) {
    return 'Provon rejected the project API key. Set a default project key in Settings → Plugins → Provon.';
  }
  if (record.payloadTooLarge) {
    return 'The tool call or its conversation evidence is too large for Provon to inspect; this tool call was blocked.';
  }
  return 'Provon guard could not be reached; this tool call was blocked by the configured fail-closed policy.';
}

function deny(reason: string, code: string): PreToolDecision {
  return {
    kind: 'deny',
    reason: boundReason(reason),
    info: { name: 'ProvonGuard', code },
  };
}
