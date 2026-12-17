// Synchronous PreToolUse decision entry used by installed guard hooks.
//
// The hook must answer before the agent executes a tool call, so this path does
// NOT detach the decision request. Evidence upload is handed to a detached
// child after the decision has been written to stdout.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import type { PendingToolAction, PendingToolCallKind } from '@provon/guardrails/types';
import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import type { OTelSpan } from '@provon/telemetry-schema';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  buildGuardEvaluationRequest,
  prepareGuardConversation,
  pendingToolCallPayload,
  type PreparedGuardConversation,
} from './guard-evidence.js';
import { createGuardCursorStore, type GuardCursorStore } from './guard-cursor-store.js';
import { debugLog, isTraceEnabled, loadTraceConfig, type ResolvedTraceTarget } from './identity.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPORT_ENV = 'PROVON_GUARD_REPORT';
/** Above the server's 7s review budget, so a slow review is reported, not cancelled. */
const REQUEST_TIMEOUT_MS = 9_000;

type GuardAction = 'allow' | 'deny' | 'ask';

interface GuardApiResponse {
  evaluationId: string;
  status: 'completed' | 'not_evaluated' | 'failed' | 'timed_out' | 'aborted';
  decision: GuardAction;
  mode: 'off' | 'enforce';
  callId: string;
  actionHash: string;
  matched: boolean;
  wouldBlock: boolean;
  wouldAsk: boolean;
  decisionSource: 'rule' | 'model' | 'fallback' | 'none';
  assessment: {
    outcome: GuardAction;
    riskLevel: string;
    userAuthorization: string;
    pDeny: number;
  } | null;
  rule: { pluginId: string; action: string; category?: string } | null;
  reason: string | null;
  failure: { kind: string; retryable: boolean; message: string } | null;
  durationMs: number;
  /** Opaque incremental cursor to echo on the next delta request. */
  cursor?: string | null;
}

interface GuardDecision {
  decision: GuardAction;
  reason: string | null;
  response: GuardApiResponse | null;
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
} | null {
  if (!payload || typeof payload !== 'object') return null;
  const toolName =
    typeof payload.tool_name === 'string' && payload.tool_name.trim()
      ? payload.tool_name.trim()
      : typeof payload.command === 'string' && payload.command.trim()
        ? // Command-only payloads use the canonical shell tool name so Bash rules apply.
          'Bash'
        : '';
  if (!toolName) return null;
  const args =
    payload.tool_input !== undefined
      ? payload.tool_input
      : typeof payload.command === 'string'
        ? { command: payload.command }
        : {};
  return {
    toolName,
    arguments: args,
    ...(typeof payload.session_id === 'string' && payload.session_id
      ? { sessionId: payload.session_id }
      : {}),
    ...(typeof payload.cwd === 'string' && payload.cwd ? { cwd: payload.cwd } : {}),
    ...(typeof payload.transcript_path === 'string' && payload.transcript_path
      ? { transcriptPath: payload.transcript_path }
      : {}),
  };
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
  cursorStore: GuardCursorStore,
): Promise<GuardDecision> {
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  if (!target.apiKey) {
    return {
      decision: 'deny',
      reason:
        'Provon guard has no project API key. Run `provon auth login` and reinstall the hooks.',
      response: null,
      failed: true,
      traceId,
      spanId,
    };
  }
  const requestBody = buildGuardEvaluationRequest({
    source: context.source,
    toolName: context.toolName,
    arguments: context.arguments,
    ...(context.cwd ? { cwd: context.cwd } : {}),
    ...(context.transcriptPath ? { transcriptPath: context.transcriptPath } : {}),
    prepared: context.conversation,
    ...(context.cursor ? { cursor: context.cursor } : {}),
    deliveredIds: context.deliveredIds,
  });
  try {
    const response = await fetch(`${apiBase(target.apiUrl)}/v1/eval`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        'content-type': 'application/json',
        'x-otel-trace-id': traceId,
        'x-otel-parent-span-id': spanId,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      debugLog(`guard: ${response.status} from ${target.apiUrl}`);
      return {
        decision: 'deny',
        reason:
          'Provon guard rejected the project API key. Create a key with evaluations:invoke and reinstall the hooks.',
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
    const body = (await response.json()) as GuardApiResponse;
    // The server accepted and merged the delta, so advance the durable
    // watermark even if the action-hash check below rejects the decision. A
    // persistence failure is non-fatal: the next hook re-sends the bounded
    // window and the server de-duplicates by stable entry id.
    try {
      cursorStore.recordDelivered(context.conversation.conversationId, {
        cursor: body.cursor ?? null,
        ids: requestBody.delta.map((entry) => entry.id),
      });
    } catch (error) {
      debugLog(`guard cursor persist: ${error instanceof Error ? error.message : String(error)}`);
    }
    // The action hash is the server's echo of what it reviewed. A mismatch
    // means the decision was not made for this action, so it must not run.
    if (body.actionHash !== (await actionHash(actionForHash(context)))) {
      return {
        decision: 'deny',
        reason: 'Provon guard returned a decision for a different action.',
        response: body,
        failed: true,
        traceId,
        spanId,
      };
    }
    // A failed review carries the project's own failure policy, which is more
    // specific than the hook's transport-level fail mode.
    const failed =
      body.status === 'failed' || body.status === 'timed_out' || body.status === 'aborted';
    return {
      decision: body.decision,
      reason: body.reason,
      response: body,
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

function decisionOutput(source: string, decision: GuardAction, reason: string | null): string {
  const message = reason ?? 'Blocked by Provon guardrails.';
  // Only Claude exposes a native confirmation flow. Every other host must
  // downgrade `ask` to a denial rather than run the call unsupervised.
  if (source === 'claude')
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision === 'ask' ? 'ask' : 'deny',
        permissionDecisionReason: message,
      },
    });
  if (source === 'cursor' || source === 'cursor-agent')
    return JSON.stringify({ permission: 'deny', user_message: message });
  // Plugin-based targets parse stdout themselves and translate the decision
  // into their host's block contract (thrown error / return value).
  if (source === 'opencode') return JSON.stringify({ decision: 'deny', reason: message });
  if (source === 'dsh' || source === 'deepseek-harness')
    return JSON.stringify({ kind: 'deny', reason: message });
  if (source === 'pi') return JSON.stringify({ block: true, reason: message });
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: message,
    },
  });
}

async function writeStdout(text: string): Promise<void> {
  await new Promise<void>((resolve) => {
    process.stdout.write(text, () => resolve());
  });
}

async function uploadReport(target: ResolvedTraceTarget, report: GuardReport): Promise<void> {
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
      // This is the same prefixed conversationId sent to /v1/eval and derived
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
    },
    resource_attributes: {
      'service.name': 'provon-agent-hooks',
      'provon.project_id': target.projectId,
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

/** argv after `provon guard evaluate`: `[source, hook]`. */
export async function dispatchGuard(
  rawArgv: string[],
  rawInput?: string,
  deps: { cursorStore?: GuardCursorStore } = {},
): Promise<void> {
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
  if (!raw.trim()) return;
  let payload: any;
  try {
    payload = JSON.parse(raw.trim());
  } catch {
    return;
  }

  if (process.env[REPORT_ENV] === '1') {
    const report = payload as GuardReport;
    for (const target of targets.filter((item) => item.projectId === report.projectId)) {
      try {
        await uploadReport(target, report);
      } catch (error) {
        debugLog(`guard report: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return;
  }

  const source = (rawArgv[0] || 'claude').toLowerCase();
  const input = normalizePayload(payload);
  if (!input) return;
  const hookName = String(payload.hook_event_name || rawArgv[1] || 'PreToolUse');
  const startedAtMs = Date.now();

  // One transcript read + conversation id per hook process. The id is derived
  // exactly like the trace ingest conversation id, so eval history and traces
  // key the same conversation.
  const conversation = prepareGuardConversation({
    source,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.transcriptPath ? { transcriptPath: input.transcriptPath } : {}),
  });

  // Persisted delta watermark. A missing/unreadable state file degrades to an
  // empty delivered set: the request then carries the bounded recent window,
  // and stable entry ids make any overlap idempotent.
  const cursorStore = deps.cursorStore ?? createGuardCursorStore();
  let persisted: ReturnType<GuardCursorStore['load']> = null;
  try {
    persisted = cursorStore.load(conversation.conversationId);
  } catch (error) {
    debugLog(`guard cursor load: ${error instanceof Error ? error.message : String(error)}`);
  }
  const cursor = persisted?.cursor;
  const deliveredIds = persisted?.sentIds ?? [];

  const evaluated = await Promise.all(
    targets.map(async (target) => ({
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
          ...(input.transcriptPath ? { transcriptPath: input.transcriptPath } : {}),
        },
        cursorStore,
      ),
    })),
  );
  const denied = evaluated.find((item) => item.decision.decision === 'deny');
  const asked = evaluated.find((item) => item.decision.decision === 'ask');
  const decision = denied?.decision ?? asked?.decision ?? evaluated[0]!.decision;

  if (decision.decision !== 'allow') {
    await writeStdout(decisionOutput(source, decision.decision, decision.reason));
  }

  for (const item of evaluated) {
    if (item.decision.response && !item.decision.response.matched && !item.decision.failed)
      continue;
    const report: GuardReport = {
      projectId: item.target.projectId,
      source,
      hook: hookName,
      toolName: input.toolName,
      conversationId: conversation.conversationId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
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
