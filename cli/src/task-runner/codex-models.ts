import { spawn, type ChildProcess } from 'node:child_process';
import type { RunnerAgentModelOption } from './agents.js';
import { killProbeProcess } from './probe-process.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const MODEL_PAGE_LIMIT = 100;
const MAX_MODEL_PAGES = 20;
const MAX_LINE_CHARS = 2 * 1024 * 1024;
const STDERR_TAIL_CHARS = 1_000;

// Short-lived read-only app-server: no approval can arrive and plugins stay unloaded.
const CODEX_APP_SERVER_ARGS = [
  '-c',
  'approval_policy=on-request',
  '-c',
  'features.plugins=false',
  'app-server',
] as const;

export interface CodexModelProbeInput {
  command: string;
  baseArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CodexModelPage {
  models: RunnerAgentModelOption[];
  nextCursor: string | null;
}

/** Reads one `model/list` page of the Codex app-server protocol. */
export function parseCodexModelPage(response: unknown): CodexModelPage {
  const record = asRecord(response);
  const rows = Array.isArray(record?.['data']) ? record['data'] : [];
  const models: RunnerAgentModelOption[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const model = parseCodexModel(row);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return { models, nextCursor: nonEmptyString(record?.['nextCursor']) };
}

export async function discoverCodexModels(
  input: CodexModelProbeInput,
): Promise<RunnerAgentModelOption[]> {
  return runCodexAppServerListing(input);
}

async function runCodexAppServerListing(
  input: CodexModelProbeInput,
): Promise<RunnerAgentModelOption[]> {
  if (input.signal?.aborted) throw new Error('Codex model probe was aborted.');
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const child = spawn(input.command, [...(input.baseArgs ?? []), ...CODEX_APP_SERVER_ARGS], {
    env: input.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let nextRequestId = 1;
  let stdoutBuffer = '';
  let stderrTail = '';
  let closedError: Error | null = null;
  const pending = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();

  const failPending = (error: Error) => {
    if (closedError) return;
    closedError = error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  const stderrSuffix = () => (stderrTail.trim() ? `: ${stderrTail.trim()}` : '');
  const onAbort = () => failPending(new Error('Codex model probe was aborted.'));

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      return;
    }
    const message = asRecord(parsed);
    if (typeof message?.['method'] === 'string') return;
    const id = message?.['id'];
    if (typeof id !== 'number') return;
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);
    const error = asRecord(message?.['error']);
    if (error) {
      const messageText = nonEmptyString(error['message']) ?? `request ${id} failed`;
      waiter.reject(new Error(`codex app-server: ${messageText}`));
      return;
    }
    waiter.resolve(message?.['result']);
  };

  child.once('error', (cause) => {
    failPending(new Error(`Could not start codex app-server: ${cause.message}`));
  });
  child.once('close', (code) => {
    failPending(
      new Error(
        `codex app-server exited with code ${code ?? 'unknown'} before answering${stderrSuffix()}`,
      ),
    );
  });
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      newline = stdoutBuffer.indexOf('\n');
      handleLine(line);
    }
    if (stdoutBuffer.length > MAX_LINE_CHARS) {
      failPending(new Error('codex app-server wrote an oversized line.'));
      killProbeProcess(child);
    }
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-STDERR_TAIL_CHARS);
  });
  child.stdin?.on('error', () => undefined);

  const send = (message: Record<string, unknown>): Error | null => {
    if (closedError) return closedError;
    if (!child.stdin || child.stdin.destroyed) {
      return new Error('codex app-server stdin is closed.');
    }
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      return null;
    } catch (cause) {
      return cause instanceof Error ? cause : new Error(String(cause));
    }
  };

  const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (closedError) return Promise.reject(closedError);
    const id = nextRequestId;
    nextRequestId += 1;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const writeError = send({ id, method, params });
      if (writeError) {
        pending.delete(id);
        reject(writeError);
      }
    });
  };

  const timer = setTimeout(() => {
    failPending(
      new Error(`codex app-server did not list models within ${timeoutMs}ms${stderrSuffix()}`),
    );
  }, timeoutMs);
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await request('initialize', {
      clientInfo: { name: 'provon-runner', title: 'Provon Runner', version: '0.0.0' },
      capabilities: { experimentalApi: true },
    });
    const notifyError = send({ method: 'initialized' });
    if (notifyError) throw notifyError;

    const models: RunnerAgentModelOption[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
      const response = await request('model/list', {
        limit: MODEL_PAGE_LIMIT,
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      });
      const parsed = parseCodexModelPage(response);
      for (const model of parsed.models) {
        if (seen.has(model.id)) continue;
        seen.add(model.id);
        models.push(model);
      }
      if (!parsed.nextCursor) break;
      cursor = parsed.nextCursor;
    }
    if (models.length === 0) throw new Error('codex app-server listed no models');
    return models;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
    cleanupChild(child);
  }
}

function cleanupChild(child: ChildProcess): void {
  child.stdout?.removeAllListeners();
  child.stderr?.removeAllListeners();
  child.stdin?.removeAllListeners();
  child.removeAllListeners();
  killProbeProcess(child);
}

function parseCodexModel(value: unknown): RunnerAgentModelOption | null {
  const row = asRecord(value);
  if (!row || row['hidden'] === true) return null;
  const id = nonEmptyString(row['model']) ?? nonEmptyString(row['id']);
  if (!id) return null;
  const reasoningEfforts: string[] = [];
  const rawEfforts = row['supportedReasoningEfforts'];
  if (Array.isArray(rawEfforts)) {
    for (const entry of rawEfforts) {
      const effort = nonEmptyString(asRecord(entry)?.['reasoningEffort']);
      if (effort && !reasoningEfforts.includes(effort)) reasoningEfforts.push(effort);
    }
  }
  return {
    id,
    label: nonEmptyString(row['displayName']) ?? id,
    reasoning_efforts: reasoningEfforts,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
