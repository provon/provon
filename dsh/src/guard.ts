import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { Logger, PreToolDecision, ToolExecution } from './dsh-types.js';
import type { GuardEvaluation, ProvonClient } from './client.js';
import { isAuthorizationError } from './client.js';
import { boundReason, errorMessage } from './content.js';
import type { ResolvedConfig } from './config.js';
import { spanIdFor, traceIdFor } from './ids.js';
import { makeSpan } from './otel.js';

export interface LastGuardDecision {
  at: number;
  tool: string;
  decision: 'allow' | 'deny' | 'error';
  reason: string | null;
  rule?: string;
}

export interface GuardHost {
  readonly config: ResolvedConfig;
  readonly logger: Logger;
  readonly client: ProvonClient | null;
  readonly canSend: boolean;
  exportSpans(spans: readonly OTelSpan[]): void;
  recordLastDecision(decision: LastGuardDecision): void;
  resourceAttributes(): Record<string, AttributeValue>;
}

/**
 * Synchronous tool boundary. Observe evaluates in the background and never
 * blocks; protect awaits one decision and maps failures through the configured
 * fail mode. Authorization failures always deny in protect because they are
 * configuration errors, not transient outages.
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
    const request = {
      toolName: exec.name,
      arguments: exec.arguments,
      ...(exec.agent?.id ? { sessionId: exec.agent.id } : {}),
      cwd: process.cwd(),
    };

    if (config.mode === 'observe') {
      void this.evaluateInBackground(exec, request, startedAt);
      return next();
    }

    try {
      const evaluation = await client.evaluate(request);
      this.record(exec, startedAt, evaluation);
      if (evaluation.decision === 'deny') {
        return deny(formatDenyReason(evaluation), 'PROVON_GUARD_DENIED');
      }
      return next();
    } catch (error) {
      this.recordFailure(exec, startedAt, error);
      const mustDeny = isAuthorizationError(error) || config.guardFailMode === 'closed';
      if (mustDeny) {
        return deny(failureReason(error), 'PROVON_GUARD_UNREACHABLE');
      }
      this.host.logger.warn(`Provon guard could not be reached; allowing ${exec.name}.`);
      return next();
    }
  }

  private async evaluateInBackground(
    exec: ToolExecution,
    request: { toolName: string; arguments: unknown; sessionId?: string; cwd?: string },
    startedAt: number,
  ): Promise<void> {
    const client = this.host.client;
    if (!client) return;
    try {
      const evaluation = await client.evaluate(request);
      this.record(exec, startedAt, evaluation);
    } catch (error) {
      this.recordFailure(exec, startedAt, error);
    }
  }

  private record(exec: ToolExecution, startedAt: number, evaluation: GuardEvaluation): void {
    const endedAt = Date.now();
    this.host.recordLastDecision({
      at: endedAt,
      tool: exec.name,
      decision: evaluation.decision,
      reason: evaluation.reason,
      ...(evaluation.rule ? { rule: evaluation.rule.pluginId } : {}),
    });
    this.host.exportSpans([
      buildGuardSpan({
        exec,
        startedAt,
        endedAt,
        evaluation,
        resourceAttributes: this.host.resourceAttributes(),
      }),
    ]);
  }

  private recordFailure(exec: ToolExecution, startedAt: number, error: unknown): void {
    const endedAt = Date.now();
    this.host.recordLastDecision({
      at: endedAt,
      tool: exec.name,
      decision: 'error',
      reason: errorMessage(error),
    });
    this.host.exportSpans([
      buildGuardSpan({
        exec,
        startedAt,
        endedAt,
        error,
        resourceAttributes: this.host.resourceAttributes(),
      }),
    ]);
  }
}

function buildGuardSpan(input: {
  exec: ToolExecution;
  startedAt: number;
  endedAt: number;
  evaluation?: GuardEvaluation;
  error?: unknown;
  resourceAttributes: Record<string, AttributeValue>;
}): OTelSpan {
  const sessionId = input.exec.agent?.id;
  const evaluation = input.evaluation;
  const failed = Boolean(input.error);
  const denied = evaluation?.decision === 'deny';
  const attributes: Record<string, AttributeValue> = {
    'provon.source': 'dsh-plugin',
    'provon.hook': 'PreToolUse',
    'provon.tool.name': input.exec.name,
    'provon.guard.decision': evaluation?.decision ?? 'error',
    'provon.cwd': process.cwd(),
  };
  if (sessionId) attributes['gen_ai.conversation.id'] = sessionId;
  if (evaluation) {
    attributes['provon.guard.mode'] = evaluation.mode;
    attributes['provon.guard.matched'] = evaluation.matched;
    attributes['provon.guard.would_block'] = evaluation.wouldBlock;
    if (evaluation.rule) {
      attributes['provon.guard.rule'] = evaluation.rule.pluginId;
      attributes['provon.guard.action'] = evaluation.rule.action;
    }
    if (evaluation.reason) attributes['provon.guard.reason'] = evaluation.reason;
  }
  if (failed) attributes['provon.guard.failed'] = true;

  return makeSpan({
    traceId: traceIdFor(['dsh-guard', sessionId ?? 'unknown', input.exec.callId]),
    spanId: spanIdFor(['dsh-guard', input.exec.callId]),
    name: 'provon.guard.tool_call',
    kind: 'INTERNAL',
    startMs: input.startedAt,
    endMs: input.endedAt,
    status: denied || failed ? 'ERROR' : 'OK',
    attributes,
    conversationId: sessionId,
    resourceAttributes: input.resourceAttributes,
    events:
      evaluation?.matched === true && evaluation.rule
        ? [
            {
              name: GUARDRAIL_MATCH_EVENT,
              time_ms: input.endedAt,
              attributes: {
                [GUARDRAIL_PLUGIN_ID_ATTRIBUTE]: evaluation.rule.pluginId,
                'provon.guard.action': evaluation.rule.action,
              },
            },
          ]
        : [],
  });
}

function formatDenyReason(evaluation: GuardEvaluation): string {
  const reason = boundReason(evaluation.reason);
  const rule = evaluation.rule ? ` (rule: ${evaluation.rule.pluginId})` : '';
  return boundReason(`Blocked by Provon: ${reason}${rule}`);
}

function failureReason(error: unknown): string {
  if (isAuthorizationError(error)) {
    return 'Provon rejected the project API key. Set a default project key in Settings → Plugins → Provon.';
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
