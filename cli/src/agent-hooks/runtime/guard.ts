// Synchronous PreToolUse decision entry used by installed guard hooks.
//
// The hook must answer before the agent executes a tool call, so this path does
// NOT detach the decision request. Evidence upload is handed to a detached
// child after the decision has been written to stdout.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  guardReviewActionHashMatches,
  parseGuardReview,
  type GuardReview,
  type GuardReviewDecision,
} from '@provon/guardrails/agent-tool-review';
import type { PendingToolAction, PendingToolCallKind } from '@provon/guardrails/types';
import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import { taskRunAttributesFromEnv } from '@provon/observability/trace/task-telemetry';
import type { OTelSpan } from '@provon/telemetry-schema';
import { agentCatalogEntry } from '@provon/agent-catalog';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  buildGuardEvaluationRequest,
  pendingKind,
  prepareGuardConversation,
  pendingToolCallPayload,
  type PreparedGuardConversation,
} from './guard-evidence.js';
import {
  createSessionCheckpointStore,
  targetCheckpointKey,
  type SessionCheckpointStore,
} from './session-checkpoint-store.js';
import { findKimiWireFile } from './kimi-session-files.js';
import { debugLog, isTraceEnabled, loadTraceConfig, type ResolvedTraceTarget } from './identity.js';
import {
  askToolAnswerReason,
  isAskUserQuestionTool,
  requestAskToolAnswer,
} from './question-answers.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPORT_ENV = 'PROVON_GUARD_REPORT';
/**
 * Server review budget is 7s; keep the client under the hosts' 10s hook
 * timeout with room for process start, transcript read and evidence spawn.
 */
const REQUEST_TIMEOUT_MS = 8_000;
/**
 * Best-effort decision-span upload runs in a detached reporter. Bound it so a
 * dead OTLP endpoint cannot keep orphaned reporter processes alive for minutes
 * (the decision itself has already been written to stdout).
 */
const REPORT_UPLOAD_TIMEOUT_MS = 10_000;
/**
 * Set by the installed-command health probe so an empty stdin is a launcher
 * check rather than a malformed tool call (no decision or evidence).
 */
const PROBE_ENV = 'PROVON_GUARD_PROBE';

type GuardAction = GuardReviewDecision;

interface GuardDecision {
  decision: GuardAction;
  reason: string | null;
  response: GuardReview | null;
  failed: boolean;
  /**
   * Trace the server review ran under. The uploaded guard span reuses it so the
   * reviewer call and the hook decision land in one trace.
   */
  traceId: string;
  spanId: string;
}

interface GuardReport {
  projectId: string;
  /** Stable target selector (same hash as the checkpoint namespace); routes the
   *  detached reporter to exactly the endpoint that produced the decision. */
  targetKey: string;
  source: string;
  hook: string;
  toolName: string;
  /** Aligned with the eval conversationId and the trace `gen_ai.conversation.id`. */
  conversationId?: string;
  cwd?: string;
  startedAtMs: number;
  endedAtMs: number;
  decision: GuardDecision;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function apiBase(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function normalizePayload(payload: any): {
  toolName: string;
  arguments: unknown;
  sessionId?: string;
  cwd?: string;
  transcriptPath?: string;
  toolUseId?: string;
} | null {
  if (!payload || typeof payload !== 'object') return null;
  // First-party hosts use snake_case; the camelCase / nested forms cover other
  // hook adapters that pipe into the same runtime. A missing tool name falls
  // back to a command-only payload, which is canonicalized to the Bash tool.
  const nestedToolCall =
    payload.toolCall && typeof payload.toolCall === 'object' && !Array.isArray(payload.toolCall)
      ? (payload.toolCall as Record<string, any>)
      : payload.tool_call &&
          typeof payload.tool_call === 'object' &&
          !Array.isArray(payload.tool_call)
        ? (payload.tool_call as Record<string, any>)
        : undefined;
  const nestedToolName =
    payload.tool && typeof payload.tool === 'object' && typeof payload.tool.name === 'string'
      ? payload.tool.name
      : typeof nestedToolCall?.name === 'string'
        ? nestedToolCall.name
        : undefined;
  const rawToolName = payload.tool_name ?? payload.toolName ?? nestedToolName;
  const toolName =
    typeof rawToolName === 'string' && rawToolName.trim()
      ? rawToolName.trim()
      : typeof payload.command === 'string' && payload.command.trim()
        ? // Command-only payloads use the canonical shell tool name so Bash rules apply.
          'Bash'
        : typeof payload.tool === 'string' && payload.tool.trim()
          ? payload.tool.trim()
          : '';
  if (!toolName) return null;
  const rawArgs =
    payload.tool_input !== undefined
      ? payload.tool_input
      : payload.toolInput !== undefined
        ? payload.toolInput
        : payload.arguments !== undefined
          ? payload.arguments
          : payload.args !== undefined
            ? payload.args
            : payload.toolArgs !== undefined
              ? payload.toolArgs
              : payload.input !== undefined
                ? payload.input
                : nestedToolCall?.args !== undefined
                  ? nestedToolCall.args
                  : typeof payload.command === 'string'
                    ? { command: payload.command }
                    : {};
  const args = normalizeArguments(rawArgs, toolName);
  const cwd =
    typeof payload.cwd === 'string' && payload.cwd
      ? payload.cwd
      : Array.isArray(payload.workspacePaths) &&
          typeof payload.workspacePaths[0] === 'string' &&
          payload.workspacePaths[0]
        ? payload.workspacePaths[0]
        : undefined;
  return {
    toolName,
    arguments: args,
    ...(stringField(payload.session_id)
      ? { sessionId: payload.session_id }
      : stringField(payload.sessionId)
        ? { sessionId: payload.sessionId }
        : stringField(payload.conversationId)
          ? { sessionId: payload.conversationId }
          : {}),
    ...(cwd ? { cwd } : {}),
    ...(stringField(payload.transcript_path)
      ? { transcriptPath: payload.transcript_path }
      : stringField(payload.transcriptPath)
        ? { transcriptPath: payload.transcriptPath }
        : {}),
    ...(stringField(payload.tool_use_id)
      ? { toolUseId: payload.tool_use_id }
      : stringField(payload.toolUseId)
        ? { toolUseId: payload.toolUseId }
        : stringField(payload.call_id)
          ? { toolUseId: payload.call_id }
          : {}),
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Adapters vary between an object, a JSON-encoded object string and a bare
 * command string. Decode the encodable forms so argument-path rules see the
 * same object the first-party hosts send; a bare string for a shell tool is
 * the command itself.
 */
function normalizeArguments(args: unknown, toolName: string): unknown {
  if (typeof args !== 'string') return args ?? {};
  const trimmed = args.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // Fall through to the bare-command interpretation.
    }
  }
  return pendingKind(toolName) === 'shell' ? { command: args } : args;
}

interface GuardEvaluationContext {
  toolName: string;
  arguments: unknown;
  source: string;
  cwd?: string;
  transcriptPath?: string;
  conversation: PreparedGuardConversation;
  cursor?: string;
  deliveredIds: readonly string[];
}

async function evaluateTarget(
  target: ResolvedTraceTarget,
  context: GuardEvaluationContext,
  checkpointStore: SessionCheckpointStore,
  checkpointTargetKey?: string,
): Promise<GuardDecision> {
  // Reuse the transcript projection's deterministic trace id so the guard span
  // and the session's transcript spans share one trace; only the span id is
  // per-call random.
  const traceId = context.conversation.traceId;
  const spanId = randomBytes(8).toString('hex');
  if (!target.apiKey) {
    return {
      decision: 'deny',
      reason: 'Provon guard has no API key. Run `provon auth login` and reinstall the hooks.',
      response: null,
      failed: true,
      traceId,
      spanId,
    };
  }
  const buildRequestBody = (cursor?: string) =>
    buildGuardEvaluationRequest({
      source: context.source,
      toolName: context.toolName,
      arguments: context.arguments,
      ...(context.cwd ? { cwd: context.cwd } : {}),
      ...(context.transcriptPath ? { transcriptPath: context.transcriptPath } : {}),
      prepared: context.conversation,
      ...(cursor ? { cursor } : {}),
      deliveredIds: context.deliveredIds,
    });
  try {
    const send = async (cursor?: string) => {
      const requestBody = buildRequestBody(cursor);
      const response = await fetch(`${apiBase(target.apiUrl)}/v1/guard`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${target.apiKey}`,
          'content-type': 'application/json',
          'x-otel-trace-id': traceId,
          'x-otel-parent-span-id': spanId,
          ...(target.projectId ? { 'x-provon-project-id': target.projectId } : {}),
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { response, requestBody };
    };

    let attempt = await send(context.cursor);
    // A stale/foreign cursor is rejected before the review runs (a fast 400).
    // Clear it and retry once without it so a corrupted/version-skewed checkpoint
    // cannot replay the same invalid token into a permanent fail-open loop. The
    // server still merges the durable trace-backed window with this delta.
    if (
      context.cursor &&
      attempt.response.status === 400 &&
      (await isCursorRejection(attempt.response))
    ) {
      debugLog('guard: server rejected the cursor; clearing it and retrying without a cursor');
      try {
        checkpointStore.clearGuardCursor(context.conversation.conversationId, checkpointTargetKey);
      } catch (error) {
        debugLog(`guard cursor clear: ${error instanceof Error ? error.message : String(error)}`);
      }
      attempt = await send(undefined);
    }
    const response = attempt.response;
    const requestBody = attempt.requestBody;
    if (response.status === 401 || response.status === 403) {
      debugLog(`guard: ${response.status} from ${target.apiUrl}`);
      return {
        decision: 'deny',
        reason:
          'Provon guard rejected the API key. Create a key with guard:invoke and reinstall the hooks.',
        response: null,
        failed: true,
        traceId,
        spanId,
      };
    }
    if (response.status === 413) {
      debugLog(`guard: 413 from ${target.apiUrl}`);
      return {
        decision: 'deny',
        reason: 'Tool call is too large for guardrail evaluation.',
        response: null,
        failed: true,
        traceId,
        spanId,
      };
    }
    if (!response.ok) {
      debugLog(`guard: ${response.status} from ${target.apiUrl}`);
      return failDecision(
        target,
        `Provon guard returned HTTP ${response.status}.`,
        traceId,
        spanId,
      );
    }
    const rawBody: unknown = await response.json();
    const bodyRecord =
      typeof rawBody === 'object' && rawBody !== null
        ? (rawBody as Record<string, unknown>)
        : undefined;
    const cursor = typeof bodyRecord?.cursor === 'string' ? bodyRecord.cursor : null;
    const review = parseGuardReview(rawBody);
    // The server accepted and merged the delta, so advance the durable
    // watermark even if the action-hash check below rejects the decision. A
    // persistence failure is non-fatal: the next hook re-sends the bounded
    // window and the server de-duplicates by stable entry id.
    try {
      checkpointStore.recordGuardDelivered(
        context.conversation.conversationId,
        {
          cursor,
          ids: requestBody.delta.map((entry) => entry.id),
        },
        checkpointTargetKey,
      );
    } catch (error) {
      debugLog(
        `guard checkpoint persist: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // The action hash is the server's echo of what it reviewed. A mismatch
    // means the decision was not made for this action, so it must not run.
    if (!(await guardReviewActionHashMatches(bodyRecord?.actionHash, actionForHash(context)))) {
      return {
        decision: 'deny',
        reason: 'Provon guard returned a decision for a different action.',
        response: review,
        failed: true,
        traceId,
        spanId,
      };
    }
    if (!review) {
      return failDecision(
        target,
        `Provon guard returned an unrecognized decision: ${String(bodyRecord?.decision)}.`,
        traceId,
        spanId,
      );
    }
    // A failed review carries the project's own failure policy, which is more
    // specific than the hook's transport-level fail mode.
    const failed =
      review.status === 'failed' || review.status === 'timed_out' || review.status === 'aborted';
    return {
      decision: review.decision,
      reason: review.reason,
      response: review,
      failed,
      traceId,
      spanId,
    };
  } catch (error) {
    debugLog(`guard: ${error instanceof Error ? error.message : String(error)}`);
    return failDecision(target, 'Provon guard could not be reached.', traceId, spanId);
  }
}

/** The exact action the request asked the server to review, rebuilt for hashing. */
function actionForHash(input: {
  toolName: string;
  arguments: unknown;
  cwd?: string;
}): PendingToolAction {
  const payload = pendingToolCallPayload({
    source: 'claude',
    toolName: input.toolName,
    arguments: input.arguments,
    ...(input.cwd ? { cwd: input.cwd } : {}),
  });
  return {
    kind: payload.kind as PendingToolCallKind,
    name: String(payload.name),
    arguments: payload.arguments,
    argumentsTruncated: false,
  };
}

/** Whether a 400 is specifically the server rejecting the opaque cursor. */
async function isCursorRejection(response: Response): Promise<boolean> {
  try {
    const data = (await response.json()) as {
      error?: { code?: unknown; details?: { field?: unknown } };
    };
    return data?.error?.details?.field === 'cursor';
  } catch {
    return false;
  }
}

function failDecision(
  target: ResolvedTraceTarget,
  reason: string,
  traceId: string,
  spanId: string,
): GuardDecision {
  return {
    decision: target.guardFailMode === 'closed' ? 'deny' : 'allow',
    reason: target.guardFailMode === 'closed' ? reason : null,
    response: null,
    failed: true,
    traceId,
    spanId,
  };
}

/**
 * Writes the host-specific stdout reply for one guard decision, using the
 * capabilities declared in the shared agent catalog. An unknown source keeps
 * the Claude hook format and never passes `ask` through: every other host must
 * downgrade `ask` to a denial rather than run the call unsupervised.
 */
function decisionOutput(source: string, decision: GuardAction, reason: string | null): string {
  const entry = agentCatalogEntry(source);
  const capabilities = entry?.capabilities;
  let message = reason ?? 'Blocked by Provon guardrails.';
  const askCapable = capabilities?.askConfirmation === true;
  if (decision === 'ask' && !askCapable) {
    const host = entry?.label ?? source;
    message = `This action requires confirmation under Provon policy, but ${host} has no confirmation prompt, so the call was blocked.${reason ? ` ${reason}` : ''}`;
  }
  const outputDecision =
    decision === 'allow' ? 'allow' : decision === 'ask' && askCapable ? 'ask' : 'deny';
  switch (capabilities?.guardReply ?? 'hook-specific-output') {
    case 'cursor-permission':
      return JSON.stringify({ permission: 'deny', user_message: message });
    case 'antigravity-decision':
      return JSON.stringify({
        decision: outputDecision,
        ...(outputDecision === 'allow' ? {} : { reason: message }),
      });
    case 'copilot-permission':
      return JSON.stringify({
        permissionDecision: outputDecision,
        permissionDecisionReason: message,
      });
    case 'hermes-action':
      return JSON.stringify(
        decision === 'ask' ? { action: 'approve', message } : { action: 'block', message },
      );
    // Plugin-based targets parse stdout themselves and translate the decision
    // into their host's block contract (thrown error / return value).
    case 'opencode-decision':
      return JSON.stringify({ decision: 'deny', reason: message });
    case 'dsh-kind':
      return JSON.stringify({ kind: 'deny', reason: message });
    case 'pi-block':
      return JSON.stringify({ block: true, reason: message });
    case 'hook-specific-output':
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: outputDecision,
          permissionDecisionReason: message,
        },
      });
  }
}

async function writeStdout(text: string): Promise<void> {
  await new Promise<void>((resolve) => {
    process.stdout.write(text, () => resolve());
  });
}

async function uploadReport(target: ResolvedTraceTarget, report: GuardReport): Promise<void> {
  // Organization-level interactive sessions have no project target; their
  // guard decisions still run, but project-attributed trace evidence is only
  // produced by task sessions that carry a project id.
  if (!target.projectId) {
    debugLog('guard report skipped: no project target');
    return;
  }
  const span: OTelSpan = {
    trace_id: report.decision.traceId,
    span_id: report.decision.spanId,
    parent_span_id: null,
    name: 'provon.guard.tool_call',
    kind: 'INTERNAL',
    start_ms: report.startedAtMs,
    end_ms: report.endedAtMs,
    // A gated (ask) or denied call is not a clean evaluation outcome, matching
    // the dsh guard-record projection so error-rate dashboards count both.
    status: report.decision.decision === 'allow' ? 'OK' : 'ERROR',
    conversation_id: report.conversationId ?? null,
    user_id: null,
    attributes: {
      // The OTLP encoder serializes attributes only; the first-class
      // conversation_id field is dropped on the wire, so mirror it onto the
      // GenAI attribute the ingest normalizer projects onto the trace summary.
      // This is the same prefixed conversationId sent to /v1/guard and derived
      // by the transcript parsers, so the guard span joins the trace session.
      ...(report.conversationId ? { 'gen_ai.conversation.id': report.conversationId } : {}),
      'provon.source': report.source,
      'provon.hook': report.hook,
      'provon.tool.name': report.toolName,
      'provon.guard.decision': report.decision.decision,
      ...(report.decision.decision === 'ask'
        ? { 'error.type': 'provon_guard_asked' }
        : report.decision.decision === 'deny'
          ? { 'error.type': 'provon_guard_denied' }
          : {}),
      ...(report.decision.response
        ? {
            'provon.guard.mode': report.decision.response.mode,
            'provon.guard.status': report.decision.response.status,
            'provon.guard.matched': report.decision.response.matched,
            // OTel attribute keys keep the repo-wide snake_case telemetry
            // convention (mirrors dsh guard-record and guardrails telemetry);
            // only the HTTP response fields above are camelCase.
            'provon.guard.would_block': report.decision.response.wouldBlock,
            'provon.guard.would_ask': report.decision.response.wouldAsk,
            ...(report.decision.response.rule
              ? {
                  'provon.guard.rule': report.decision.response.rule.pluginId,
                  'provon.guard.action': report.decision.response.rule.action,
                }
              : {}),
            ...(report.decision.response.assessment
              ? {
                  'provon.guard.assessment.outcome': report.decision.response.assessment.outcome,
                  'provon.guard.assessment.p_deny': report.decision.response.assessment.pDeny,
                  'provon.guard.assessment.risk': report.decision.response.assessment.riskLevel,
                  'provon.guard.assessment.authorization':
                    report.decision.response.assessment.userAuthorization,
                }
              : {}),
          }
        : { 'provon.guard.failed': true }),
      ...(report.decision.reason ? { 'provon.guard.reason': report.decision.reason } : {}),
      ...(report.cwd ? { 'provon.cwd': report.cwd } : {}),
      ...taskRunAttributesFromEnv(process.env),
    },
    resource_attributes: {
      'service.name': 'provon-agent-hooks',
      ...(target.projectId ? { 'provon.project_id': target.projectId } : {}),
    },
    scope_name: 'provon.guard',
    events:
      report.decision.response?.matched === true && report.decision.response.rule
        ? [
            {
              name: GUARDRAIL_MATCH_EVENT,
              time_ms: report.endedAtMs,
              attributes: {
                [GUARDRAIL_PLUGIN_ID_ATTRIBUTE]: report.decision.response.rule.pluginId,
                'provon.guard.action': report.decision.response.rule.action,
              },
            },
          ]
        : [],
  };
  const headers: Record<string, string> = {};
  if (target.apiKey) headers['Authorization'] = `Bearer ${target.apiKey}`;
  if (target.projectId) headers['X-Provon-Project-Id'] = target.projectId;
  await postOtlpTraces({
    endpoint: target.otelUrl,
    headers,
    payload: encodeOtlpTraceExport([span]),
    timeoutMs: REPORT_UPLOAD_TIMEOUT_MS,
  });
}

function spawnReporter(report: GuardReport): void {
  try {
    const child = spawn(process.execPath, [process.argv[1]!, ...process.argv.slice(2)], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, [REPORT_ENV]: '1' },
    });
    child.once('error', () => undefined);
    child.stdin.once('error', () => undefined);
    child.stdin.end(JSON.stringify(report));
    child.unref();
  } catch {
    /* evidence upload is best-effort */
  }
}

/** argv after `provon hook invoke <source> preToolUse`: `[source, hook]`. */
export async function dispatchGuard(
  rawArgv: string[],
  rawInput?: string,
  deps: { checkpointStore?: SessionCheckpointStore } = {},
): Promise<void> {
  // The doctor/setup health probe runs the stored command with empty stdin
  // purely to verify the launcher starts. Short-circuit before config, parsing
  // or network work so probes never become synthetic guard failures.
  if (process.env[PROBE_ENV] === '1') return;

  const config = loadTraceConfig();
  const targets = config.targets.filter(isTraceEnabled);
  if (targets.length === 0) {
    // A guard hook without a usable configuration cannot evaluate anything.
    // Fail closed (deny) instead of silently allowing every tool call. A
    // syntactically valid config whose targets are all explicitly switched
    // off (disable flag or PROVON_TRACE_DISABLE) is an intentional off state
    // and stays silent; report-only children have nothing to upload either.
    if (process.env[REPORT_ENV] !== '1') {
      const explicitlyDisabled =
        config.status === 'valid' &&
        (process.env.PROVON_TRACE_DISABLE === '1' || config.targets.every((t) => t.disable));
      if (!explicitlyDisabled) {
        const source = (rawArgv[0] || 'claude').toLowerCase();
        const reason =
          config.status === 'invalid'
            ? 'Provon guard configuration is invalid. Fix PROVON_TRACE_CONFIG or reinstall the guard hook.'
            : 'Provon guard is not configured. Reinstall the guard hook or set PROVON_TRACE_CONFIG.';
        await writeStdout(decisionOutput(source, 'deny', reason));
      }
    }
    return;
  }

  const raw = rawInput ?? (await readStdin());
  let payload: any = null;
  let malformed = false;
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw.trim());
    } catch {
      malformed = true;
    }
  }

  if (process.env[REPORT_ENV] === '1') {
    if (!payload || typeof payload !== 'object') return;
    const report = payload as GuardReport;
    // Address exactly the target that produced this decision. Matching only by
    // projectId would fan one report out to every same-project target and, with
    // one reporter per target, duplicate each span N×N.
    const reportTargets = report.targetKey
      ? targets.filter((item) => targetCheckpointKey(item) === report.targetKey)
      : targets.filter((item) => item.projectId === report.projectId);
    for (const target of reportTargets) {
      try {
        await uploadReport(target, report);
      } catch (error) {
        debugLog(`guard report: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return;
  }

  const source = (rawArgv[0] || 'claude').toLowerCase();
  const hookName = String(
    payload?.hook_event_name ?? payload?.hookEventName ?? rawArgv[1] ?? 'PreToolUse',
  );
  const startedAtMs = Date.now();
  const input = malformed ? null : normalizePayload(payload);

  // Ask-user tools are questions, not guarded actions: let the project
  // question ledgers answer from team evidence when they can, and otherwise
  // fall through so the host asks its person normally.
  if (input && isAskUserQuestionTool(input.toolName)) {
    const outcome = await requestAskToolAnswer(targets, {
      source,
      toolName: input.toolName,
      arguments: input.arguments,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.toolUseId ? { toolUseId: input.toolUseId } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    });
    if (outcome.answered && outcome.answerText) {
      await writeStdout(decisionOutput(source, 'deny', askToolAnswerReason(outcome.answerText)));
      return;
    }
  }

  // An unreadable / unrecognized payload means the guard cannot certify the
  // action. Route it through the same per-target fail mode as a transport
  // failure and still emit evidence: never a silent allow with no audit.
  let evaluated: Array<{ target: ResolvedTraceTarget; decision: GuardDecision }>;
  let conversationId = 'unknown';
  let reportToolName = 'unknown';
  let reportCwd: string | undefined;

  if (!input) {
    const reason = !raw.trim()
      ? 'Provon guard received an empty tool-call payload.'
      : malformed
        ? 'Provon guard received malformed tool-call JSON.'
        : 'Provon guard could not identify the tool call in the hook payload.';
    evaluated = targets.map((target) => ({
      target,
      decision: failDecision(
        target,
        reason,
        randomBytes(16).toString('hex'),
        randomBytes(8).toString('hex'),
      ),
    }));
  } else {
    reportToolName = input.toolName;
    reportCwd = input.cwd;
    const resolvedTranscriptPath =
      input.transcriptPath ??
      (source === 'kimi' && input.sessionId
        ? (findKimiWireFile(input.sessionId) ?? undefined)
        : undefined);
    // One transcript read + conversation id per hook process. The id is derived
    // exactly like the trace ingest conversation id, so eval history and traces
    // key the same conversation.
    const conversation = prepareGuardConversation({
      source,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(resolvedTranscriptPath ? { transcriptPath: resolvedTranscriptPath } : {}),
    });
    conversationId = conversation.conversationId;

    // Durable session watermarks shared with the trace shipper. A
    // missing/unreadable state file degrades to an empty delivered set: the
    // request then carries the bounded recent window, and stable entry ids
    // make any overlap idempotent. Multiple targets have independent server
    // cursors, so their positions are namespaced by target.
    const checkpointStore = deps.checkpointStore ?? createSessionCheckpointStore();

    evaluated = await Promise.all(
      targets.map(async (target) => {
        const checkpointTargetKey = targets.length === 1 ? undefined : targetCheckpointKey(target);
        let persisted: ReturnType<SessionCheckpointStore['loadGuard']> = null;
        try {
          persisted = checkpointStore.loadGuard(conversation.conversationId, checkpointTargetKey);
        } catch (error) {
          debugLog(
            `guard checkpoint load: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const cursor = persisted?.cursor;
        const deliveredIds = persisted?.sentIds ?? [];
        return {
          target,
          decision: await evaluateTarget(
            target,
            {
              toolName: input.toolName,
              arguments: input.arguments,
              source,
              conversation,
              ...(cursor ? { cursor } : {}),
              deliveredIds,
              ...(input.cwd ? { cwd: input.cwd } : {}),
              ...(resolvedTranscriptPath ? { transcriptPath: resolvedTranscriptPath } : {}),
            },
            checkpointStore,
            checkpointTargetKey,
          ),
        };
      }),
    );
  }

  const denied = evaluated.find((item) => item.decision.decision === 'deny');
  const asked = evaluated.find((item) => item.decision.decision === 'ask');
  const decision = denied?.decision ?? asked?.decision ?? evaluated[0]!.decision;

  if (decision.decision !== 'allow') {
    await writeStdout(decisionOutput(source, decision.decision, decision.reason));
  } else if (agentCatalogEntry(source)?.capabilities.explicitAllowReply) {
    // Antigravity's PreToolUse output treats an explicit `allow` as delegating
    // without a prompt; staying silent would fall back to its default policy.
    await writeStdout(decisionOutput(source, 'allow', null));
  }

  // Every evaluation is evidence: clean allows supply the funnel denominator
  // (total calls / allowed / matched / failed) and join the session trace.
  for (const item of evaluated) {
    const report: GuardReport = {
      projectId: item.target.projectId,
      targetKey: targetCheckpointKey(item.target),
      source,
      hook: hookName,
      toolName: reportToolName,
      conversationId,
      ...(reportCwd ? { cwd: reportCwd } : {}),
      startedAtMs,
      endedAtMs: Date.now(),
      decision: item.decision,
    };
    if (process.env.PROVON_TRACE_SYNC === '1') {
      try {
        await uploadReport(item.target, report);
      } catch (error) {
        debugLog(`guard report: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      spawnReporter(report);
    }
  }
}
