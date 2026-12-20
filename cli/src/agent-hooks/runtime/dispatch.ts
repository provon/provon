// Hook-payload dispatch for the evidence half of the unified `hook invoke`
// entry. Reads the hook payload from stdin, resolves source + hook, routes to a
// handler. Never throws to the caller (a hook failure must not surface to the
// agent).
//
// This module is intentionally dependency-light: it uses only node builtins +
// the ingest root modules (transcript projection + OTLP upload), so the trace entry
// stays near the node cold-start floor.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  projectTranscriptText,
  type OTelResourceAttributes,
  type ProjectedTranscript,
} from '../../ingest/transcript-projection.js';
import {
  createSessionCheckpointStore,
  targetCheckpointKey,
  type SessionCheckpointStore,
} from './session-checkpoint-store.js';
import { selectIncrementalTraceSpans, traceConversationId } from './incremental-trace.js';
import { acquireTraceFlushLock } from './trace-flush-lock.js';
import { tracePolicyForEvent, compactHookEvent } from '../hook-event-phase.js';
import { memoryInjectionEnabled } from '../memory-mode.js';
import { fetchMemoryContext } from './memory-context.js';
import {
  extractMemoryContextQuery,
  memoryContextEventKind,
  memoryContextHost,
  renderMemoryContextOutput,
} from './memory-context-output.js';
import { normalizeOpencodeMessages } from './opencode-payload.js';
import { findPiSessionFile } from './pi-session-files.js';
import {
  debugLog,
  isTraceEnabled,
  traceConfigElements,
  withActiveTraceTarget,
  type ResolvedTraceTarget,
} from './identity.js';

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
    'provon.project_id': target.projectId,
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

    const selection = selectIncrementalTraceSpans(projected.spans, ackedSpanIds, {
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
  const transcriptPath = payload?.transcript_path || payload?.transcriptPath;
  if (!transcriptPath || typeof transcriptPath !== 'string') {
    debugLog(`${source} ${hookName}: no transcript_path in payload`);
    return;
  }
  let text: string;
  try {
    text = fs.readFileSync(transcriptPath, 'utf8');
  } catch (err) {
    debugLog(
      `${source} ${hookName}: failed to read transcript ${transcriptPath}: ${(err as Error).message}`,
    );
    return;
  }
  if (!text.trim()) return;

  const extra: Record<string, string> = {};
  if (payload?.cwd) extra['provon.cwd'] = String(payload.cwd);
  if (payload?.session_id) extra['provon.session_id'] = String(payload.session_id);

  const projected = projectTranscriptText(text, {
    filePath: transcriptPath,
    resourceAttributes: buildResourceAttributes(source, hookName, target, extra),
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

/** Pi handler: payload carries session identity; transcript is read from Pi's session dir. */
async function handlePiPayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
  ship: ProjectedShipper,
): Promise<void> {
  const sessionFile = payload?.sessionFile;
  const sessionId = payload?.sessionId;
  if (!sessionFile && !sessionId) {
    debugLog(`pi ${hookName}: no sessionFile or sessionId in payload`);
    return;
  }
  const piDir =
    process.env.PI_CODING_AGENT_DIR?.trim() || path.join(process.env.HOME || '~', '.pi', 'agent');
  const sessionsRoot = path.join(piDir, 'sessions');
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
    debugLog(`pi ${hookName}: transcript not found for ${sessionIdText ?? sessionFile}`);
    return;
  }
  const text = fs.readFileSync(transcriptPath, 'utf8');
  if (!text.trim()) return;

  const extra: Record<string, string> = {};
  if (payload?.cwd) extra['provon.cwd'] = String(payload.cwd);
  if (sessionId) extra['provon.session_id'] = String(sessionId);

  const projected = projectTranscriptText(text, {
    filePath: transcriptPath,
    resourceAttributes: buildResourceAttributes('pi', hookName, target, extra),
  });
  if (projected.eventCount === 0) return;
  await ship(projected, `pi ${hookName}: ${projected.spans.length} spans`);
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
  const hookName: string = payload.hook_event_name || payload.hookEventName || argv[1] || '';
  const policy = tracePolicyForEvent(hookName);
  debugLog(`source=${source} hook=${hookName} delivery=${policy.delivery} root=${policy.root}`);

  // Automatic memory injection runs in the foreground parent so the host reads
  // the additionalContext JSON on stdout. The detached trace child has stdout
  // ignored, so skip it there to avoid a duplicate fetch.
  if (process.env[DETACH_MARK] !== '1') {
    await maybeInjectMemoryContext({ targets, source, hookName, payload });
  }

  // Ordinary evidence hooks must not sit on the ingest round-trip. A compaction
  // barrier runs in-process because the transcript may be rewritten immediately.
  if (policy.delivery !== 'barrier' && detachWanted() && (await forkDetached(raw))) {
    debugLog('payload handed to detached reporter; hook returns');
    return;
  }

  // One durable checkpoint file for this hook process; each target gets its own
  // watermark namespace so multi-project reporting stays isolated.
  const checkpointStore = createSessionCheckpointStore();
  // A barrier shares one end-to-end deadline across every target; detached
  // evidence events keep their own generous per-upload timeout.
  const barrierDeadlineMs =
    policy.delivery === 'barrier' ? Date.now() + BARRIER_TOTAL_BUDGET_MS : undefined;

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
      if (source === 'claude' || source === 'claude-code') {
        await handleTranscriptPayload(payload, source, hookName, target, ship);
      } else if (source === 'codex') {
        await handleTranscriptPayload(payload, source, hookName, target, ship);
      } else if (source === 'dsh' || source === 'deepseek-harness') {
        await handleTranscriptPayload(payload, source, hookName, target, ship);
      } else if (source === 'cursor' || source === 'cursor-agent') {
        await handleTranscriptPayload(payload, source, hookName, target, ship);
      } else if (source === 'opencode') {
        await handleOpencodePayload(payload, hookName, target, ship);
      } else if (source === 'pi') {
        await handlePiPayload(payload, hookName, target, ship);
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
      await withActiveTraceTarget(target, () => runTarget(target));
    }
  } else {
    await withActiveTraceTarget(targets[0]!, () => runTarget(targets[0]!));
  }
}

/**
 * Best-effort automatic memory injection for hosts with a verified
 * additional-context stdout contract (Claude Code and Cursor). Other hosts read
 * the file-first MEMORY.md loop or the Memory REST API. Never throws: a memory
 * outage must not affect trace capture or the agent.
 */
async function maybeInjectMemoryContext(input: {
  targets: readonly ResolvedTraceTarget[];
  source: string;
  hookName: string;
  payload: any;
}): Promise<void> {
  try {
    const eventKind = memoryContextEventKind(compactHookEvent(input.hookName));
    if (!eventKind) return;
    const host = memoryContextHost(input.source);
    if (!host) return;
    const target = input.targets.find((candidate) => memoryInjectionEnabled(candidate.memoryMode));
    if (!target) return;
    const query = extractMemoryContextQuery(input.payload);
    // Session start delivers the stable core (baseline); each prompt delivers
    // query-ranked recall. Both render through the same server injection contract.
    const layer = eventKind === 'session_start' ? 'baseline' : 'recall';
    const context = await fetchMemoryContext(target, query, 4_000, layer);
    if (!context) return;
    const output = renderMemoryContextOutput(host, eventKind, context);
    if (!output) return;
    await new Promise<void>((resolve) => {
      process.stdout.write(output, () => resolve());
    });
  } catch (error) {
    debugLog(`memory injection skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}
