// Hook-payload dispatch for the lightweight `ingest trace` entry. Reads the hook
// payload from stdin, resolves source + hook, routes to a handler. Never throws
// to the caller (a hook failure must not surface to the agent).
//
// This module is intentionally dependency-light: it uses only node builtins +
// the ingest root modules (transcript projection + OTLP upload), so the trace entry
// stays near the node cold-start floor.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { postOtlpTraces } from '../../ingest/otlp-upload.js';
import {
  projectTranscriptText,
  type OTelResourceAttributes,
} from '../../ingest/transcript-projection.js';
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

/** Structured trace flags as parsed by the Commander `ingest trace` command. */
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
      // Re-exec the complete entry argv (including the `ingest trace`/global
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

async function uploadProjected(
  target: ResolvedTraceTarget,
  exportRequest: ReturnType<typeof projectTranscriptText>['exportRequest'],
  label: string,
): Promise<void> {
  const headers: Record<string, string> = {};
  if (target.apiKey) headers['Authorization'] = `Bearer ${target.apiKey}`;
  if (target.projectId) headers['X-Provon-Project-Id'] = target.projectId;
  await postOtlpTraces({
    endpoint: target.otelUrl,
    headers,
    payload: exportRequest,
  });
  debugLog(`${label}: upload attempted`);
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
  await uploadProjected(
    target,
    projected.exportRequest,
    `${source} ${hookName}: ${projected.spans.length} spans for ${transcriptPath}`,
  );
}

/** OpenCode handler: payload carries session + messages directly (no transcript file). */
async function handleOpencodePayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
): Promise<void> {
  const messages = payload?.messages;
  if (!Array.isArray(messages) || !messages.length) {
    debugLog(`opencode ${hookName}: no messages in payload`);
    return;
  }
  const text = messages.map((m: any) => JSON.stringify(m)).join('\n');

  const extra: Record<string, string> = {};
  if (payload?.directory) extra['provon.cwd'] = String(payload.directory);
  if (payload?.sessionID) extra['provon.session_id'] = String(payload.sessionID);

  const projected = projectTranscriptText(text, {
    filePath: 'opencode-messages.jsonl',
    resourceAttributes: buildResourceAttributes('opencode', hookName, target, extra),
  });
  if (projected.eventCount === 0) return;
  await uploadProjected(
    target,
    projected.exportRequest,
    `opencode ${hookName}: ${projected.spans.length} spans`,
  );
}

/** Pi handler: payload carries session identity; transcript is read from Pi's session dir. */
async function handlePiPayload(
  payload: any,
  hookName: string,
  target: ResolvedTraceTarget,
): Promise<void> {
  const sessionFile = payload?.sessionFile;
  const sessionId = payload?.sessionId;
  if (!sessionFile && !sessionId) {
    debugLog(`pi ${hookName}: no sessionFile or sessionId in payload`);
    return;
  }
  let transcriptPath = sessionFile;
  if (!transcriptPath) {
    const piDir =
      process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || '~', '.pi', 'agent');
    transcriptPath = path.join(piDir, 'sessions', `${sessionId}.jsonl`);
  }
  if (!fs.existsSync(transcriptPath)) {
    debugLog(`pi ${hookName}: transcript not found at ${transcriptPath}`);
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
  await uploadProjected(
    target,
    projected.exportRequest,
    `pi ${hookName}: ${projected.spans.length} spans`,
  );
}

// ---------- Main dispatch ----------

/** argv = args AFTER the entry, i.e. `[source, hookName]` plus optional --mode/--report-level flags. */
export async function dispatch(rawArgv: string[]): Promise<void> {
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

  const raw = await readStdin();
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

  // Hook processes must not sit on the ingest HTTP round-trip: hand the payload
  // to a detached re-exec and return.
  if (detachWanted() && (await forkDetached(raw))) {
    debugLog('payload handed to detached reporter; hook returns');
    return;
  }

  const source = (argv[0] || inferSource(payload)).toLowerCase();
  const hookName: string = payload.hook_event_name || argv[1] || '';
  debugLog(`source=${source} hook=${hookName}`);

  const runTarget = async (target: ResolvedTraceTarget): Promise<void> => {
    if (!isTraceEnabled(target)) {
      debugLog('trace disabled for this target; skip');
      return;
    }
    try {
      if (source === 'claude' || source === 'claude-code') {
        await handleTranscriptPayload(payload, source, hookName, target);
      } else if (source === 'codex') {
        await handleTranscriptPayload(payload, source, hookName, target);
      } else if (source === 'dsh' || source === 'deepseek-harness') {
        await handleTranscriptPayload(payload, source, hookName, target);
      } else if (source === 'cursor' || source === 'cursor-agent') {
        await handleTranscriptPayload(payload, source, hookName, target);
      } else if (source === 'opencode') {
        await handleOpencodePayload(payload, hookName, target);
      } else if (source === 'pi') {
        await handlePiPayload(payload, hookName, target);
      } else {
        debugLog(`unknown source: ${source}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      debugLog(`handler error: ${source} ${hookName}: ${message}`);
    }
  };

  // Multi-target: report to each target serially.
  if (targets.length > 1) {
    for (const target of targets) {
      await withActiveTraceTarget(target, () => runTarget(target));
    }
  } else {
    await withActiveTraceTarget(targets[0]!, () => runTarget(targets[0]!));
  }
}
