import type { ApiClient } from './client';
import type {
  AgentExecutionEvent,
  AgentExecutionStatus,
  AgentToolSnapshot,
  PlaygroundAgentRequest,
} from '@provon/playground/playground';
import type {
  SystemOneRequest,
  SystemOneResponse,
} from '@provon/gateway/providers/systemone/types';

const PLAYGROUNDS_BASE = '/playgrounds';

/** MCP tools the signed-in principal can invoke in this project right now. */
export function listPlaygroundTools(client: ApiClient): Promise<{ tools: AgentToolSnapshot[] }> {
  return client.get<{ tools: AgentToolSnapshot[] }>(`${PLAYGROUNDS_BASE}/tools`);
}

export interface InstantAgentExecution {
  status: AgentExecutionStatus;
  final_output: string | null;
  error: string | null;
}

/**
 * Run one canvas column through the tool-aware server loop. The server holds no
 * Playground record for this run; the stream ends with a throwaway execution
 * summary rather than a persisted one.
 */
export async function executeInstantAgent(
  client: ApiClient,
  options: {
    model: string;
    request: PlaygroundAgentRequest;
    enabledToolNames: string[];
    onEvent?: (event: AgentExecutionEvent) => void;
    signal?: AbortSignal;
  },
): Promise<InstantAgentExecution> {
  const response = await client.rawRequest('POST', `${PLAYGROUNDS_BASE}/instant-agent-executions`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: options.model,
      request: options.request,
      enabled_tool_names: options.enabledToolNames,
    }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return consumeAgentExecutionStream(response, options.onEvent);
}

export async function executeInstantPlay(
  client: ApiClient,
  options: {
    model: string;
    request: PlaygroundAgentRequest;
    onToken?: (delta: string) => void;
    signal?: AbortSignal;
  },
): Promise<string> {
  const response = await client.rawRequest('POST', `${PLAYGROUNDS_BASE}/instant-executions`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: options.model, request: options.request, stream: true }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return consumeStreamedCompletion(response, options.onToken);
}

export interface InstantDecisionResult {
  decision: SystemOneResponse;
  raw: string;
}

export async function executeInstantDecision(
  client: ApiClient,
  options: {
    model: string;
    request: Omit<SystemOneRequest, 'model'>;
    signal?: AbortSignal;
  },
): Promise<InstantDecisionResult> {
  const response = await client.rawRequest('POST', `${PLAYGROUNDS_BASE}/instant-decisions`, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: options.model, request: options.request }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(
      errorMessageFromBody(raw) ?? `Decision request failed with status ${response.status}`,
    );
  }
  const parsed = safeJson(raw) as SystemOneResponse | null;
  if (!parsed) throw new Error('Decision response was not valid JSON.');
  return { decision: parsed, raw };
}

function errorMessageFromBody(raw: string): string | null {
  const parsed = safeJson(raw) as { error?: { message?: unknown }; message?: unknown } | null;
  const message = parsed?.error?.message ?? parsed?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : null;
}

async function consumeAgentExecutionStream(
  response: Response,
  onEvent?: (event: AgentExecutionEvent) => void,
): Promise<InstantAgentExecution> {
  if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
  if (!response.body) throw new Error('Run stream was empty.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const settled: { execution: InstantAgentExecution | null } = { execution: null };
  let streamError: string | null = null;
  const consume = (block: string) => {
    const eventName = block
      .split('\n')
      .find((line) => line.startsWith('event:'))
      ?.slice(6)
      .trim();
    const data = block
      .split('\n')
      .find((line) => line.startsWith('data:'))
      ?.slice(5)
      .trim();
    if (!data) return;
    const parsed = safeJson(data) as
      | { execution?: InstantAgentExecution }
      | AgentExecutionEvent
      | null;
    if (!parsed) return;
    if (eventName === 'done' && 'execution' in parsed && parsed.execution) {
      settled.execution = parsed.execution;
      return;
    }
    if ('kind' in parsed) {
      if (parsed.kind === 'execution.failed' && typeof parsed.payload.error === 'string') {
        streamError = parsed.payload.error;
      }
      onEvent?.(parsed);
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = buffer.indexOf('\n\n');
    while (separator !== -1) {
      consume(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) consume(buffer);
  if (!settled.execution) {
    throw new Error(streamError ?? 'Run stream ended before the result was ready.');
  }
  if (settled.execution.status !== 'completed') {
    throw new Error(settled.execution.error ?? 'Run did not complete.');
  }
  return settled.execution;
}

async function consumeStreamedCompletion(
  response: Response,
  onToken?: (delta: string) => void,
): Promise<string> {
  if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  const consume = (block: string) => {
    for (const line of block.split('\n')) {
      if (!line.trimStart().startsWith('data:')) continue;
      const data = line.trimStart().slice(5).trim();
      if (!data || data === '[DONE]') continue;
      const parsed = safeJson(data) as {
        choices?: Array<{ delta?: { content?: unknown } }>;
      } | null;
      const delta = parsed?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string') {
        output += delta;
        onToken?.(delta);
      }
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = buffer.indexOf('\n\n');
    while (separator !== -1) {
      consume(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) consume(buffer);
  return output;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
