// Synchronous PreToolUse decision entry used by installed guard hooks.
//
// The hook must answer before the agent executes a tool call, so this path does
// NOT detach the decision request. Evidence upload is handed to a detached
// child after the decision has been written to stdout.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
} from '@provon/observability/guardrails/hits';
import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import type { OTelSpan } from '@provon/telemetry-schema';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  debugLog,
  isTraceEnabled,
  traceConfigElements,
  type ResolvedTraceTarget,
} from './identity.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPORT_ENV = 'PROVON_GUARD_REPORT';
const REQUEST_TIMEOUT_MS = 8_000;

interface GuardApiResponse {
  decision: 'allow' | 'deny';
  mode: 'off' | 'audit' | 'enforce';
  matched: boolean;
  wouldBlock: boolean;
  rule: { pluginId: string; action: string; category?: string } | null;
  reason: string | null;
  error?: 'evaluation_failed';
}

interface GuardDecision {
  decision: 'allow' | 'deny';
  reason: string | null;
  response: GuardApiResponse | null;
  failed: boolean;
}

interface GuardReport {
  projectId: string;
  source: string;
  hook: string;
  toolName: string;
  sessionId?: string;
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
  };
}

async function evaluateTarget(
  target: ResolvedTraceTarget,
  input: { toolName: string; arguments: unknown; source: string; sessionId?: string; cwd?: string },
): Promise<GuardDecision> {
  if (!target.apiKey) {
    return {
      decision: 'deny',
      reason:
        'Provon guard has no project API key. Run `provon auth login` and reinstall the hooks.',
      response: null,
      failed: true,
    };
  }
  try {
    const response = await fetch(`${apiBase(target.apiUrl)}/v1/guardrails/evaluate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${target.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        stage: 'pre_tool_use',
        endpoint: 'chat-completions',
        body: {
          messages: [
            {
              role: 'assistant',
              tool_calls: [
                {
                  type: 'function',
                  function: {
                    name: input.toolName,
                    arguments: JSON.stringify(input.arguments ?? {}),
                  },
                },
              ],
            },
          ],
        },
        source: input.source,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      debugLog(`guard: ${response.status} from ${target.apiUrl}`);
      return {
        decision: 'deny',
        reason:
          'Provon guard rejected the project API key. Create a key with guardrails:evaluate and reinstall the hooks.',
        response: null,
        failed: true,
      };
    }
    if (response.status === 413) {
      debugLog(`guard: 413 from ${target.apiUrl}`);
      return {
        decision: 'deny',
        reason: 'Tool call is too large for guardrail evaluation.',
        response: null,
        failed: true,
      };
    }
    if (!response.ok) {
      debugLog(`guard: ${response.status} from ${target.apiUrl}`);
      return failDecision(target, `Provon guard returned HTTP ${response.status}.`);
    }
    const body = (await response.json()) as GuardApiResponse;
    if (body.error === 'evaluation_failed') {
      return failDecision(target, 'Provon guard could not evaluate this tool call.');
    }
    return {
      decision: body.decision === 'deny' ? 'deny' : 'allow',
      reason: body.reason,
      response: body,
      failed: false,
    };
  } catch (error) {
    debugLog(`guard: ${error instanceof Error ? error.message : String(error)}`);
    return failDecision(target, 'Provon guard could not be reached.');
  }
}

function failDecision(target: ResolvedTraceTarget, reason: string): GuardDecision {
  return {
    decision: target.guardFailMode === 'closed' ? 'deny' : 'allow',
    reason: target.guardFailMode === 'closed' ? reason : null,
    response: null,
    failed: true,
  };
}

function decisionOutput(source: string, reason: string | null): string {
  const message = reason ?? 'Blocked by Provon guardrails.';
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
    trace_id: randomBytes(16).toString('hex'),
    span_id: randomBytes(8).toString('hex'),
    parent_span_id: null,
    name: 'provon.guard.tool_call',
    kind: 'INTERNAL',
    start_ms: report.startedAtMs,
    end_ms: report.endedAtMs,
    status: report.decision.decision === 'deny' ? 'ERROR' : 'OK',
    conversation_id: report.sessionId ?? null,
    user_id: null,
    attributes: {
      'provon.source': report.source,
      'provon.hook': report.hook,
      'provon.tool.name': report.toolName,
      'provon.guard.decision': report.decision.decision,
      ...(report.decision.response
        ? {
            'provon.guard.mode': report.decision.response.mode,
            'provon.guard.matched': report.decision.response.matched,
            'provon.guard.would_block': report.decision.response.wouldBlock,
            ...(report.decision.response.rule
              ? {
                  'provon.guard.rule': report.decision.response.rule.pluginId,
                  'provon.guard.action': report.decision.response.rule.action,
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
export async function dispatchGuard(rawArgv: string[], rawInput?: string): Promise<void> {
  const targets = traceConfigElements().filter(isTraceEnabled);
  if (targets.length === 0) return;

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
  const evaluated = await Promise.all(
    targets.map(async (target) => ({
      target,
      decision: await evaluateTarget(target, {
        toolName: input.toolName,
        arguments: input.arguments,
        source,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      }),
    })),
  );
  const denied = evaluated.find((item) => item.decision.decision === 'deny');
  const decision = denied?.decision ?? evaluated[0]!.decision;

  if (decision.decision === 'deny') {
    await writeStdout(decisionOutput(source, decision.reason));
  }

  for (const item of evaluated) {
    if (item.decision.response && !item.decision.response.matched && !item.decision.failed)
      continue;
    const report: GuardReport = {
      projectId: item.target.projectId,
      source,
      hook: hookName,
      toolName: input.toolName,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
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
