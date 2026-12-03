import type { GatewayUsage } from '../usage/types.js';
import { extractResponseMetadata } from './metadata.js';
import { parseJsonRecord } from '../http/json.js';
import {
  responseContent,
  responseEventContent,
  GatewayResponseContentAccumulator,
  type GatewayResponseContent,
} from './response-content.js';

export type GatewayResponseEndpoint = 'chat-completions' | 'responses' | 'messages';

export interface GatewayAssembledToolCall {
  id: string | null;
  name: string | null;
  argumentsText: string;
}
export interface AssembledSegment {
  shape: GatewayResponseEndpoint;
  segment: string;
  text: string;
  toolCalls: GatewayAssembledToolCall[];
  content: GatewayResponseContent[];
  /** Exact upstream bytes. Nothing is delivered until the complete check passes. */
  replay: Uint8Array;
  byteCount: number;
  durationMs: number;
}
export type SegmentBufferOutcome =
  | { status: 'complete'; segment: AssembledSegment; usage?: GatewayUsage }
  | { status: 'too_large'; byteCount: number; durationMs: number; usage?: GatewayUsage }
  | { status: 'incomplete'; byteCount: number; durationMs: number; usage?: GatewayUsage };

/** Reads a complete response under byte/time limits, using the same content extraction as streaming. */
export async function assembleProtectedSegment(input: {
  body: ReadableStream<Uint8Array>;
  endpoint: GatewayResponseEndpoint;
  isEventStream: boolean;
  now: () => number;
  maxBytes: number;
  maxMs: number;
  signal?: AbortSignal | null;
}): Promise<SegmentBufferOutcome> {
  const startedAt = input.now();
  const reader = input.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  let timedOut = false;
  let aborted = input.signal?.aborted ?? false;
  const durationMs = () => Math.max(0, input.now() - startedAt);
  const cancelRead = () => {
    void reader.cancel().catch(() => undefined);
  };
  const onAbort = () => {
    aborted = true;
    cancelRead();
  };
  const timer = setTimeout(
    () => {
      timedOut = true;
      cancelRead();
    },
    Math.max(0, input.maxMs),
  );
  (timer as { unref?: () => void }).unref?.();
  input.signal?.addEventListener('abort', onAbort, { once: true });
  let readFailed = false;
  try {
    for (;;) {
      if (aborted) break;
      if (durationMs() >= input.maxMs) {
        timedOut = true;
        break;
      }
      const chunk = await reader.read();
      if (aborted || timedOut || chunk.done || !chunk.value) break;
      chunks.push(chunk.value);
      byteCount += chunk.value.byteLength;
      if (byteCount > input.maxBytes) break;
    }
  } catch {
    readFailed = true;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onAbort);
    cancelRead();
    reader.releaseLock();
  }
  const replay = concatBytes(chunks);
  const text = new TextDecoder().decode(replay);
  const usage = text
    ? extractResponseMetadata(input.endpoint === 'messages' ? 'anthropic' : 'openai', text).usage
    : undefined;
  if (readFailed || aborted || timedOut || byteCount > input.maxBytes) {
    return {
      status: byteCount > input.maxBytes ? 'too_large' : 'incomplete',
      byteCount,
      durationMs: durationMs(),
      usage,
    };
  }
  const accumulator = new GatewayResponseContentAccumulator();
  try {
    if (input.isEventStream) {
      for (const event of text.split(/\r?\n\r?\n/))
        accumulator.append(responseEventContent(event, input.endpoint));
    } else {
      const body = parseJsonRecord(text);
      if (body) accumulator.append(responseContent(input.endpoint, body));
    }
  } catch {
    return { status: 'incomplete', byteCount, durationMs: durationMs(), usage };
  }
  const content = accumulator.content;
  const answer = content
    .filter((item) => item.kind === 'text')
    .map((item) => item.text)
    .join('');
  const toolCalls = content
    .filter((item) => item.kind === 'tool_arguments')
    .map((item) => ({
      id: item.toolId ?? null,
      name: item.toolName ?? null,
      argumentsText: item.text,
    }));
  return {
    status: 'complete',
    usage,
    segment: {
      shape: input.endpoint,
      segment: JSON.stringify({
        text: answer,
        tool_calls: toolCalls.map((call) => ({
          id: call.id,
          name: call.name,
          arguments: call.argumentsText,
        })),
      }),
      text: answer,
      toolCalls,
      content,
      replay,
      byteCount,
      durationMs: durationMs(),
    },
  };
}
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
