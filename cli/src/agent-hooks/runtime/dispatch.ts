// Hook-payload dispatch for the evidence half of the unified `hook invoke`
// entry. Reads the hook payload from stdin, resolves source + hook, routes to a
// handler. Never throws to the caller (a hook failure must not surface to the
// agent).
//
// This module is intentionally dependency-light: it uses only node builtins +
// the ingest root modules (transcript projection + OTLP upload), so the trace entry
// stays near the node cold-start floor.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentCatalogEntry } from '@provon/agent-catalog';
import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import { taskRunAttributesFromEnv } from '@provon/observability/trace/task-telemetry';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  projectTranscriptText,
  type OTelResourceAttributes,
  type ProjectedTranscript,
} from '../../ingest/transcript-projection.js';
import { timestampMsFromValue } from '../../transcripts/transcript-event.js';
import {
  createSessionCheckpointStore,
  targetCheckpointKey,
  type SessionCheckpointStore,
} from './session-checkpoint-store.js';
import { selectIncrementalTraceSpans, traceConversationId } from './incremental-trace.js';
import { acquireTraceFlushLock } from './trace-flush-lock.js';
import { tracePolicyForEvent, compactHookEvent } from '../hook-event-phase.js';
import { memoryInjectionEnabled } from '../memory-mode.js';
import { fetchGuidesContext } from './guides-context.js';
import { fetchMemoryContext } from './memory-context.js';
import { isSessionStartEvent, renderSessionContextOutput } from './session-context-output.js';
import { normalizeOpencodeMessages } from './opencode-payload.js';
import { findKimiWireFile } from './kimi-session-files.js';
import { findPiSessionFile } from './pi-session-files.js';
import {
  debugLog,
  isTraceEnabled,
  traceConfigElements,
  type ResolvedTraceTarget,
} from './identity.js';
import { captureAskToolAnswerFromHook } from './question-answers.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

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

/** Best-effort source inference when argv didn't carry it (argv is authoritative). */
function inferSource(payload: any): string {
  if (payload && typeof payload === 'object' && typeof payload.transcript_path === 'string') {
    return 'claude';
  }
  return 'codex';
}

const TRACE_FLAG_ENV: Record<string, string> = {
  '--mode': 'PROVON_TRACE_MODE',
  '--report-level': 'PROVON_TRACE_REPORT_LEVEL',
  '--path': 'PROVON_TRACE_PATH',
  '--disable': 'PROVON_TRACE_DISABLE',
};

/** Structured trace flags as parsed by the Commander `hook invoke` command. */
export interface TraceFlagValues {
  mode?: string;
  reportLevel?: string;
  path?: string;
  disable?: string;
}

/**
 * Apply Commander-parsed trace flags to the environment. The raw-argv entry
 * (applyTraceFlags) and the Commander entry share the same env contract.
 */
export function applyTraceFlagValues(values: TraceFlagValues): void {
  if (values.mode) process.env.PROVON_TRACE_MODE = values.mode;
  if (values.reportLevel) process.env.PROVON_TRACE_REPORT_LEVEL = values.reportLevel;
  if (values.path) process.env.PROVON_TRACE_PATH = values.path;
  if (values.disable !== undefined) process.env.PROVON_TRACE_DISABLE = values.disable;
}

/**
 * Pull `--mode` / `--report-level` / `--path` / `--disable` out of the entry argv
 * into their env vars, returning the remaining positionals.
 */
export function applyTraceFlags(argv: string[]): string[] {
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const env = TRACE_FLAG_ENV[name];
    if (!env) {
      rest.push(arg);
      continue;
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value != null) process.env[env] = value;
  }
  return rest;
}

/**
 * Marks the detached continuation child (and blocks a re-fork inside it).
 * `PROVON_TRACE_SYNC=1` keeps everything in-process — for tests and manual runs.
 */
const DETACH_MARK = 'PROVON_TRACE_DETACHED';

function detachWanted(): boolean {
  if (process.env[DETACH_MARK] === '1') return false;
  if (process.env.PROVON_TRACE_SYNC === '1') return false;
  if (process.env.PROVON_TRACE_DEBUG === '1') return false;
  return true;
}

/**
 * PreCompact is a synchronous host barrier: Claude Code, Codex and Cursor kill
 * the hook process at 15s. Reserve ~4s for node startup, transcript
 * read/projection and the checkpoint write, so the WHOLE multi-target flush
 * shares one network budget instead of `per-target timeout × target count`.
 */
export const BARRIER_TOTAL_BUDGET_MS = 11_000;
/**
 * MiniMax caps every installed handler timeout at 10s, so its PreCompact
 * barrier must finish the same ~4s startup/read/write reserve inside that
 * tighter host window.
 */
const BARRIER_TOTAL_BUDGET_BY_SOURCE_MS: Partial<Record<string, number>> = {
  minimax: 6_000,
};
/** Per-request cap preserved for the common single-target barrier. */
const BARRIER_PER_TARGET_CAP_MS = 6_000;
const DETACHED_UPLOAD_TIMEOUT_MS = 30_000;

/**
 * Budget for one barrier target's fetch: never above the per-target cap and
 * never beyond the shared deadline. A deadline already passed yields 1ms so a
 * request cannot outlive the host window; the dispatch loop skips scheduling a
 * target once the deadline is reached.
 */
export function barrierTargetTimeoutMs(deadlineMs: number, nowMs: number): number {
  return Math.max(1, Math.min(BARRIER_PER_TARGET_CAP_MS, deadlineMs - nowMs));
}

/**
 * Re-exec the trace entry as a DETACHED child, hand it the already-read payload
 * on stdin, and return as soon as the payload is delivered (milliseconds). Parsing
 * + ingest then finish in the orphan, outside the host's synchronous hook window
 * and its timeout.
 */
function forkDetached(raw: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      // Re-exec the complete entry argv (including `hook invoke`/global
      // option words) so the child goes through the same command path. Slicing
      // only the tail would drop the command words for the Commander bin.
      const child = spawn(process.execPath, [process.argv[1]!, ...process.argv.slice(2)], {
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, [DETACH_MARK]: '1' },
      });
      child.once('error', () => settle(false));
      child.stdin.once('error', () => settle(false));
      child.stdin.once('finish', () => {
        child.unref();
        settle(true);
      });
      child.stdin.end(raw);
    } catch {
      settle(false);
    }
  });
}

// ---------- Shared upload helper ----------

function buildResourceAttributes(
  source: string,
  hookName: string,
  target: ResolvedTraceTarget,
  extra: Record<string, string> = {},
): OTelResourceAttributes {
  const attrs: OTelResourceAttributes = {
    'provon.source': source,
    'provon.hook': hookName,
    ...(target.projectId ? { 'provon.project_id': target.projectId } : {}),
  };
  for (const [key, value] of Object.entries(extra)) {
    attrs[key] = value;
  }
  return attrs;
}

export type ProjectedShipper = (projected: ProjectedTranscript, label: string) => Promise<void>;

/**
 * Ship only the spans this target has not acknowledged yet. Child spans are
 * immutable and sent once; the root is sent when changed or forced by a
 * terminal/barrier event. The trace watermark advances only after every OTLP
 * chunk is accepted, so a failed upload replays the same stable spans.
 */
export async function shipProjectedIncremental(input: {
  target: ResolvedTraceTarget;
  projected: ProjectedTranscript;
  label: string;
  checkpointStore: SessionCheckpointStore;
  targetKey?: string;
  forceRoot?: boolean;
  timeoutMs?: number;
}): Promise<void> {
  const { target, projected, label, checkpointStore, targetKey } = input;
  // Traces are project-attributed evidence. Organization-level hook configs
  // carry no project; only task-dispatched sessions supply one.
  if (!target.projectId) {
    debugLog(`${label}: no project target; trace upload skipped`);
    return;
  }
  const conversationId = traceConversationId(projected.spans) ?? 'unknown';

  const flushLock = acquireTraceFlushLock({
    checkpointFilePath: checkpointStore.filePath,
    conversationId,
    ...(targetKey ? { targetKey } : {}),
  });
  if (!flushLock) {
    debugLog(`${label}: another flush owns ${conversationId}`);
    return;
  }

  try {
    let ackedSpanIds = new Set<string>();
    let previousRootHash: string | undefined;
    try {
      const prior = checkpointStore.loadTrace(conversationId, targetKey);
      ackedSpanIds = new Set(prior?.ackedSpanIds ?? []);
      previousRootHash = prior?.rootHash;
    } catch (error) {
      debugLog(`${label}: trace checkpoint load failed: ${(error as Error).message}`);
    }

    // Attribute this run's event spans to the dispatched task/run. The session
    // root span aggregates the whole conversation and is re-sent whenever it
    // changes, so it belongs to the session rather than any single run and must
    // not be re-tagged by a resumed run. Run detail resolves that shared root
    // from the trace summary instead.
    const taskAttrs = taskRunAttributesFromEnv(process.env);
    const spanSource =
      Object.keys(taskAttrs).length > 0
        ? projected.spans.map((span) =>
            span.parent_span_id === null
              ? span
              : { ...span, attributes: { ...span.attributes, ...taskAttrs } },
          )
        : projected.spans;
    const selection = selectIncrementalTraceSpans(spanSource, ackedSpanIds, {
      previousRootHash,
      forceRoot: input.forceRoot,
    });
    if (selection.spans.length === 0) {
      debugLog(`${label}: no spans to upload`);
      return;
    }

    const headers: Record<string, string> = {};
    if (target.apiKey) headers['Authorization'] = `Bearer ${target.apiKey}`;
    if (target.projectId) headers['X-Provon-Project-Id'] = target.projectId;

    const accepted = await postOtlpTraces({
      endpoint: target.otelUrl,
      headers,
      payload: encodeOtlpTraceExport(selection.spans),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    });
    debugLog(
      `${label}: incremental upload (${selection.freshSpanIds.length} new spans, root=${selection.rootIncluded}) accepted=${accepted}`,
    );

    // Advance only on acceptance. Persistence failure is non-fatal: the next hook
    // replays the same stable ids and intake de-duplicates them.
    if (accepted) {
      try {
        checkpointStore.recordTraceAcked(
          conversationId,
          {
            spanIds: selection.freshSpanIds,
            ...(selection.rootIncluded && selection.rootHash
              ? { rootHash: selection.rootHash }
              : {}),
          },
          targetKey,
        );
      } catch (error) {
        debugLog(`${label}: trace checkpoint persist failed: ${(error as Error).message}`);
      }
    }
  } finally {
    flushLock.release();
  }
}

// ---------- Per-source handlers ----------

/**
 * Generic transcript-path handler: reads the transcript file from the payload,
 * parses + projects it via the ingest layer used by every hook, and uploads via OTLP HTTP.
 * Used by Claude, Codex, dsh, and Cursor.
 */
async function handleTranscriptPayload(
  payload: any,
  source: string,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
): Promise<void> {
  const sessionId = payloadSessionId(payload);
  let transcriptPath: string | undefined =
    typeof payload?.transcript_path === 'string' && payload.transcript_path
      ? payload.transcript_path
      : typeof payload?.transcriptPath === 'string' && payload.transcriptPath
        ? payload.transcriptPath
        : undefined;
  if (!transcriptPath && source === 'kimi' && sessionId) {
    transcriptPath = findKimiWireFile(sessionId) ?? undefined;
  }
  if (!transcriptPath && source === 'copilot' && sessionId) {
    const candidate = copilotSessionEventsPath(sessionId);
    if (candidate && fs.existsSync(candidate)) transcriptPath = candidate;
  }
  const inlineText =
    typeof payload?.__provon_transcript_text === 'string'
      ? payload.__provon_transcript_text
      : undefined;
  if (!transcriptPath && inlineText === undefined) {
    debugLog(`${source} ${hookName}: no transcript_path in payload`);
    return;
  }
  let text: string;
  if (inlineText !== undefined) {
    text = inlineText;
  } else {
    try {
      text = fs.readFileSync(transcriptPath!, 'utf8');
    } catch (err) {
      debugLog(
        `${source} ${hookName}: failed to read transcript ${transcriptPath}: ${(err as Error).message}`,
      );
      return;
    }
  }
  if (!text.trim()) return;

  const extra: Record<string, string> = {};
  if (payload?.cwd) extra['provon.cwd'] = String(payload.cwd);
  if (sessionId) extra['provon.session_id'] = sessionId;

  const projected = projectTranscriptText(text, {
    filePath: transcriptPath ?? `zcode-${String(sessionId ?? 'session')}.jsonl`,
    resourceAttributes: buildResourceAttributes(source, hookName, target, extra),
    ...((source === 'zcode' || source === 'workbuddy' || source === 'copilot') && sessionId
      ? { fallbackSessionId: sessionId }
      : {}),
    ...(typeof payload?.__provon_transcript_timestamp_ms === 'number'
      ? { fallbackTimestampMs: payload.__provon_transcript_timestamp_ms }
      : {}),
  });
  if (projected.eventCount === 0) {
    debugLog(`${source} ${hookName}: transcript has no events`);
    return;
  }
  await ship(
    projected,
    `${source} ${hookName}: ${projected.spans.length} spans for ${transcriptPath}`,
  );
}

/** Session identity carried by hook payloads under snake_case or camelCase keys. */
function payloadSessionId(payload: any): string | undefined {
  for (const key of ['session_id', 'sessionId']) {
    const value = payload?.[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

/** Copilot CLI stores per-session transcripts under `$COPILOT_HOME/session-state/<id>/events.jsonl`. */
function copilotSessionEventsPath(sessionId: string): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) return null;
  const copilotHome = process.env.COPILOT_HOME?.trim() || path.join(os.homedir(), '.copilot');
  return path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
}

/** Hermes payload `extra` object (event-specific kwargs), when present. */
function payloadExtra(payload: any): Record<string, unknown> {
  const extra = payload?.extra;
  return extra && typeof extra === 'object' && !Array.isArray(extra)
    ? (extra as Record<string, unknown>)
    : {};
}

/** Event time from a payload when present; callers fall back to receive time. */
function payloadEventTimestampMs(payload: any, extra: Record<string, unknown> = {}): number | null {
  for (const value of [
    payload?.timestamp,
    payload?.createdAt,
    payload?.created_at,
    payload?.time,
    extra.timestamp,
    extra.createdAt,
    extra.created_at,
    extra.time,
  ]) {
    const ms = timestampMsFromValue(value);
    if (ms !== null && ms > 0) return ms;
  }
  return null;
}

/**
 * Hermes shell hooks expose the full OpenAI-format conversation history in
 * `pre_llm_call` / `post_llm_call` payloads instead of a transcript path.
 * Build a synthetic Hermes message log and project it through the shared
 * transcript pipeline.
 */
async function handleHermesPayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
): Promise<void> {
  // Hermes v1.0.8 moves event-specific kwargs (user_message,
  // conversation_history, assistant_response, model) under `payload.extra`;
  // older/top-level payloads still fall back to the root object.
  const extraPayload = payloadExtra(payload);
  const field = (key: string): unknown => extraPayload[key] ?? payload?.[key];
  const historyValue = Array.isArray(extraPayload.conversation_history)
    ? extraPayload.conversation_history
    : Array.isArray(payload?.conversation_history)
      ? payload.conversation_history
      : [];
  const history = historyValue.filter(
    (item: unknown) => item && typeof item === 'object' && !Array.isArray(item),
  );
  const messages: Record<string, unknown>[] = history.map((item: Record<string, unknown>) => ({
    ...item,
  }));
  const userMessage =
    typeof field('user_message') === 'string' ? (field('user_message') as string) : '';
  const assistantResponse =
    typeof field('assistant_response') === 'string' ? (field('assistant_response') as string) : '';
  if (userMessage) {
    const last = messages.at(-1);
    if (!last || last.role !== 'user' || openaiMessageText(last.content) !== userMessage) {
      messages.push({ role: 'user', content: userMessage });
    }
  }
  if (assistantResponse) {
    const last = messages.at(-1);
    if (
      !last ||
      last.role !== 'assistant' ||
      openaiMessageText(last.content) !== assistantResponse
    ) {
      messages.push({ role: 'assistant', content: assistantResponse });
    }
  }
  if (messages.length === 0) {
    debugLog(`hermes ${hookName}: no conversation history in payload`);
    return;
  }
  const rawSessionId = field('session_id');
  const sessionId = typeof rawSessionId === 'string' && rawSessionId ? rawSessionId : 'unknown';
  const rawCwd = field('cwd');
  const cwd = typeof rawCwd === 'string' ? rawCwd : undefined;
  const rawModel = field('model');
  const model = typeof rawModel === 'string' ? rawModel : undefined;
  const eventTimeMs = payloadEventTimestampMs(payload, extraPayload) ?? Date.now();
  const text = messages
    .map((message, index) =>
      JSON.stringify({
        type: 'hermes_message',
        id: `hermes-msg-${index}`,
        uuid: `hermes-msg-${index}`,
        sessionId,
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        ...message,
        timestamp: message.timestamp ?? message.createdAt ?? message.time ?? eventTimeMs + index,
      }),
    )
    .join('\n');

  const extra: Record<string, string> = {};
  if (cwd) extra['provon.cwd'] = cwd;
  if (sessionId !== 'unknown') extra['provon.session_id'] = sessionId;
  const safeSession = sessionId.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 120);
  const projected = projectTranscriptText(text, {
    filePath: `hermes-${safeSession}.jsonl`,
    sourceOverride: 'hermes',
    resourceAttributes: buildResourceAttributes('hermes', hookName, target, extra),
  });
  if (projected.eventCount === 0) {
    debugLog(`hermes ${hookName}: transcript has no events`);
    return;
  }
  await ship(projected, `hermes ${hookName}: ${projected.spans.length} spans`);
}

/**
 * TRAE hooks carry session_id/cwd and per-event fields (prompt, tool call +
 * response, final assistant message) but no transcript file. Build a small
 * synthetic message turn per trace event so decisions and evidence still join
 * the same `trae:<session_id>` conversation.
 */
async function handleTraePayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
): Promise<void> {
  const compact = hookName.replace(/[-_.\s]+/g, '').toLowerCase();
  const sessionId = typeof payload?.session_id === 'string' ? payload.session_id : 'unknown';
  const cwd = typeof payload?.cwd === 'string' ? payload.cwd : undefined;
  const records: Record<string, unknown>[] = [];
  const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
  if (compact === 'userpromptsubmit') {
    const prompt = typeof payload?.prompt === 'string' ? payload.prompt : '';
    if (prompt.trim()) {
      records.push({
        id: `trae-user-${digest(`${sessionId}:${prompt}`)}`,
        role: 'user',
        content: prompt,
      });
    }
  } else if (compact === 'posttooluse') {
    const toolName =
      typeof payload?.tool_name === 'string'
        ? payload.tool_name
        : typeof payload?.llm_tool_name === 'string'
          ? payload.llm_tool_name
          : '';
    if (toolName.trim()) {
      const input = payload?.tool_input ?? payload?.arguments ?? {};
      const callId =
        typeof payload?.tool_use_id === 'string' && payload.tool_use_id.trim()
          ? payload.tool_use_id
          : `trae-call-${digest(`${sessionId}:${toolName}:${JSON.stringify(input)}`)}`;
      const callRecordId = `trae-call-${digest(callId)}`;
      const resultRecordId = `trae-result-${digest(callId)}`;
      records.push({
        id: callRecordId,
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: { name: toolName, arguments: JSON.stringify(input ?? {}) },
          },
        ],
      });
      records.push({
        id: resultRecordId,
        role: 'tool',
        tool_call_id: callId,
        content: responseText(payload?.tool_response),
      });
    }
  } else if (compact === 'stop') {
    const assistant = payload?.last_assistant_message;
    if (typeof assistant === 'string' && assistant.trim()) {
      records.push({
        id: `trae-assistant-${digest(`${sessionId}:${assistant}`)}`,
        role: 'assistant',
        content: assistant,
      });
    }
  }
  if (records.length === 0) {
    debugLog(`trae ${hookName}: no event content to project`);
    return;
  }
  const eventTimeMs = payloadEventTimestampMs(payload) ?? Date.now();
  const text = records
    .map((record, index) =>
      JSON.stringify({
        type: 'trae_message',
        sessionId,
        ...(cwd ? { cwd } : {}),
        ...record,
        timestamp: eventTimeMs + index,
      }),
    )
    .join('\n');
  const extra: Record<string, string> = {};
  if (cwd) extra['provon.cwd'] = cwd;
  if (payload?.session_id) extra['provon.session_id'] = sessionId;
  const safeSession = sessionId.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 120);
  const projected = projectTranscriptText(text, {
    filePath: `trae-${safeSession}.jsonl`,
    sourceOverride: 'trae',
    resourceAttributes: buildResourceAttributes('trae', hookName, target, extra),
  });
  if (projected.eventCount === 0) {
    debugLog(`trae ${hookName}: transcript has no events`);
    return;
  }
  await ship(projected, `trae ${hookName}: ${projected.spans.length} spans`);
}

function responseText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return openaiMessageText(value);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.text === 'string') return record.text;
    try {
      return JSON.stringify(record);
    } catch {
      return '';
    }
  }
  return '';
}

function openaiMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part || typeof part !== 'object' || Array.isArray(part)) return '';
      const record = part as Record<string, unknown>;
      return typeof record.text === 'string' ? record.text : '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Hook sources whose payload carries a host transcript file path that can be
 * auto-detected and projected by the shared transcript pipeline.
 */
const TRANSCRIPT_PAYLOAD_SOURCES: ReadonlySet<string> = new Set([
  'claude',
  'claude-code',
  'codex',
  'dsh',
  'deepseek-harness',
  'cursor',
  'cursor-agent',
  'codebuddy',
  'droid',
  'qwen',
  'qoder',
  'antigravity',
  'copilot',
  'zcode',
  'kimi',
  'minimax',
  'workbuddy',
]);

/** OpenCode handler: payload carries SDK message pairs or normalized messages. */
async function handleOpencodePayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
): Promise<void> {
  const sessionId = payload?.sessionID || payload?.sessionId || payload?.session?.id;
  const messages = normalizeOpencodeMessages(payload?.messages).map((message) => ({
    ...message,
    ...(sessionId && !message.sessionId ? { sessionId } : {}),
  }));
  if (!messages.length) {
    debugLog(`opencode ${hookName}: no recognizable messages in payload`);
    return;
  }
  const text = messages.map((m) => JSON.stringify(m)).join('\n');
  const safeSession = String(sessionId ?? 'unknown')
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .slice(0, 120);

  const extra: Record<string, string> = {};
  if (payload?.directory) extra['provon.cwd'] = String(payload.directory);
  if (sessionId) extra['provon.session_id'] = String(sessionId);

  const projected = projectTranscriptText(text, {
    filePath: `opencode-${safeSession}.jsonl`,
    resourceAttributes: buildResourceAttributes('opencode', hookName, target, extra),
    sourceOverride: 'generic',
  });
  if (projected.eventCount === 0) return;
  await ship(projected, `opencode ${hookName}: ${projected.spans.length} spans`);
}

/** Pi-family session directory root for the given source (`pi` or `omp`). */
function piFamilyAgentDir(source: string): string {
  if (source === 'omp') {
    // omp is a Pi drop-in fork and reads PI_CODING_AGENT_DIR (not
    // OMP_CODING_AGENT_DIR); keep the latter only as a fallback for legacy
    // environments.
    return (
      process.env.PI_CODING_AGENT_DIR?.trim() ||
      process.env.OMP_CODING_AGENT_DIR?.trim() ||
      path.join(process.env.HOME || '~', '.omp', 'agent')
    );
  }
  return (
    process.env.PI_CODING_AGENT_DIR?.trim() || path.join(process.env.HOME || '~', '.pi', 'agent')
  );
}

/** Pi handler: payload carries session identity; transcript is read from Pi's session dir. */
async function handlePiPayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
  source: 'pi' | 'omp' = 'pi',
): Promise<void> {
  const sessionFile = payload?.sessionFile;
  const sessionId = payload?.sessionId;
  if (!sessionFile && !sessionId) {
    debugLog(`${source} ${hookName}: no sessionFile or sessionId in payload`);
    return;
  }
  const sessionsRoot = path.join(piFamilyAgentDir(source), 'sessions');
  const sessionIdText = String(sessionId);
  const safeSessionId = /^[A-Za-z0-9._-]+$/.test(sessionIdText) ? sessionIdText : null;
  let transcriptPath: string | undefined =
    typeof sessionFile === 'string' && fs.existsSync(sessionFile) ? sessionFile : undefined;

  if (!transcriptPath && safeSessionId) {
    const flatPath = path.join(sessionsRoot, `${safeSessionId}.jsonl`);
    if (fs.existsSync(flatPath)) transcriptPath = flatPath;
    else transcriptPath = findPiSessionFile(sessionsRoot, safeSessionId) ?? undefined;
  }

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    debugLog(`${source} ${hookName}: transcript not found for ${sessionIdText ?? sessionFile}`);
    return;
  }
  const text = fs.readFileSync(transcriptPath, 'utf8');
  if (!text.trim()) return;

  const extra: Record<string, string> = {};
  if (payload?.cwd) extra['provon.cwd'] = String(payload.cwd);
  if (sessionId) extra['provon.session_id'] = String(sessionId);

  const projected = projectTranscriptText(text, {
    filePath: transcriptPath,
    resourceAttributes: buildResourceAttributes(source, hookName, target, extra),
  });
  if (projected.eventCount === 0) return;
  await ship(projected, `${source} ${hookName}: ${projected.spans.length} spans`);
}

// ---------- Main dispatch ----------

/** argv = args AFTER the entry, i.e. `[source, hookName]` plus optional --mode/--report-level flags. */
export async function dispatch(rawArgv: string[], rawInput?: string): Promise<void> {
  const argv = applyTraceFlags(rawArgv);

  const targets = traceConfigElements();
  if (targets.length === 0) {
    debugLog('no PROVON_TRACE_CONFIG; skip');
    return;
  }
  if (targets.length <= 1 && !isTraceEnabled(targets[0]!)) {
    debugLog('tracing disabled; skip');
    return;
  }

  const raw = rawInput ?? (await readStdin());
  if (!raw.trim()) {
    debugLog('empty stdin; skip');
    return;
  }

  let payload: any;
  try {
    payload = JSON.parse(raw.trim());
  } catch {
    debugLog('stdin is not valid JSON; skip');
    return;
  }
  if (!payload || typeof payload !== 'object') return;

  const source = (argv[0] || inferSource(payload)).toLowerCase();
  const rawHookName = payload.hook_event_name ?? payload.hookEventName ?? argv[1] ?? '';
  const hookName = typeof rawHookName === 'string' ? rawHookName : String(rawHookName);
  const policy = tracePolicyForEvent(hookName);
  debugLog(`source=${source} hook=${hookName} delivery=${policy.delivery} root=${policy.root}`);

  // ZCode's transcript_path is a temporary file removed once the hook process
  // exits. Snapshot it before detaching so the reporter reads a stable copy.
  let outboundRaw = raw;
  if (
    source === 'zcode' &&
    typeof payload.transcript_path === 'string' &&
    payload.transcript_path
  ) {
    try {
      const transcriptText = fs.readFileSync(payload.transcript_path, 'utf8');
      if (transcriptText) {
        payload.__provon_transcript_text = transcriptText;
        const info = fs.statSync(payload.transcript_path);
        const base = info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
        if (Number.isFinite(base) && base > 0) {
          payload.__provon_transcript_timestamp_ms = Math.floor(base);
        }
        outboundRaw = JSON.stringify(payload);
      }
    } catch {
      /* missing temp transcript: continue without it */
    }
  }

  // Automatic session context (memory + guides) runs in the foreground
  // parent so the host reads the additionalContext JSON on stdout. The detached
  // trace child has stdout ignored, so skip it there to avoid a duplicate fetch.
  if (process.env[DETACH_MARK] !== '1') {
    await maybeInjectSessionContext({ targets, source, hookName, payload });
    await captureAskToolAnswerFromHook({ targets, source, hookName, payload });
  }

  // Ordinary evidence hooks must not sit on the ingest round-trip. A compaction
  // barrier runs in-process because the transcript may be rewritten immediately.
  if (policy.delivery !== 'barrier' && detachWanted() && (await forkDetached(outboundRaw))) {
    debugLog('payload handed to detached reporter; hook returns');
    return;
  }

  // One durable checkpoint file for this hook process; each target gets its own
  // watermark namespace so multi-project reporting stays isolated.
  const checkpointStore = createSessionCheckpointStore();
  // A barrier shares one end-to-end deadline across every target; detached
  // evidence events keep their own generous per-upload timeout.
  const barrierDeadlineMs =
    policy.delivery === 'barrier'
      ? Date.now() + (BARRIER_TOTAL_BUDGET_BY_SOURCE_MS[source] ?? BARRIER_TOTAL_BUDGET_MS)
      : undefined;

  const runTarget = async (target: ResolvedTraceTarget): Promise<void> => {
    if (!isTraceEnabled(target)) {
      debugLog('trace disabled for this target; skip');
      return;
    }
    const targetKey = targets.length === 1 ? undefined : targetCheckpointKey(target);
    const ship: ProjectedShipper = (projected, label) =>
      shipProjectedIncremental({
        target,
        projected,
        label,
        checkpointStore,
        targetKey,
        forceRoot: policy.root === 'force',
        // Computed after the transcript read/projection so their time is part
        // of the shared barrier budget rather than added on top of it.
        timeoutMs:
          barrierDeadlineMs === undefined
            ? DETACHED_UPLOAD_TIMEOUT_MS
            : barrierTargetTimeoutMs(barrierDeadlineMs, Date.now()),
      });
    try {
      if (source === 'hermes') {
        await handleHermesPayload(payload, hookName, target, ship);
      } else if (source === 'trae') {
        await handleTraePayload(payload, hookName, target, ship);
      } else if (TRANSCRIPT_PAYLOAD_SOURCES.has(source)) {
        await handleTranscriptPayload(payload, source, hookName, target, ship);
      } else if (source === 'opencode') {
        await handleOpencodePayload(payload, hookName, target, ship);
      } else if (source === 'pi' || source === 'omp') {
        await handlePiPayload(payload, hookName, target, ship, source);
      } else {
        debugLog(`unknown source: ${source}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      debugLog(`handler error: ${source} ${hookName}: ${message}`);
    }
  };

  // Multi-target: report to each target serially under the shared barrier
  // deadline. Once the budget is spent, remaining targets skip this barrier;
  // their forced root is still reconciled by later lifecycle events.
  if (targets.length > 1) {
    for (const target of targets) {
      if (barrierDeadlineMs !== undefined && Date.now() >= barrierDeadlineMs) {
        debugLog('barrier budget exhausted; skip remaining targets until the next event');
        break;
      }
      await runTarget(target);
    }
  } else {
    await runTarget(targets[0]!);
  }
}

/**
 * Best-effort session-start context injection (project memories and guide
 * rules) for hosts whose catalog entry accepts the additional-context stdout
 * reply. Other hosts read project memory and guide rules through the API. Never
 * throws: a context outage must not affect trace capture or the agent.
 */
async function maybeInjectSessionContext(input: {
  targets: readonly ResolvedTraceTarget[];
  source: string;
  hookName: string;
  payload: any;
}): Promise<void> {
  try {
    if (!isSessionStartEvent(compactHookEvent(input.hookName))) return;
    if (agentCatalogEntry(input.source)?.capabilities.sessionContextOutput !== true) return;
    const memoryTarget = input.targets.find((candidate) =>
      memoryInjectionEnabled(candidate.memoryMode),
    );
    const guideTarget = input.targets.find((candidate) => candidate.apiKey);
    if (!memoryTarget && !guideTarget) return;
    const [memory, guide] = await Promise.all([
      memoryTarget ? fetchMemoryContext(memoryTarget, 4_000) : Promise.resolve(null),
      guideTarget ? fetchGuidesContext(guideTarget, 4_000) : Promise.resolve(null),
    ]);
    const blocks = [memory, guide].filter(
      (block): block is string => typeof block === 'string' && block.trim().length > 0,
    );
    if (blocks.length === 0) return;
    const output = renderSessionContextOutput(blocks.join('\n\n'));
    if (!output) return;
    await new Promise<void>((resolve) => {
      process.stdout.write(output, () => resolve());
    });
  } catch (error) {
    debugLog(
      `session context injection skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
