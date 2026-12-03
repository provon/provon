import { describe, expect, it, vi } from 'vitest';
import { assembleProtectedSegment } from './protected-response.js';

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function fakeClock(): { now: () => number; tick: (ms: number) => void } {
  let t = 1_000;
  return { now: () => t, tick: (ms) => void (t += ms) };
}

async function assemble(opts: {
  body: ReadableStream<Uint8Array>;
  endpoint?: 'chat-completions' | 'responses' | 'messages';
  isEventStream?: boolean;
  maxBytes?: number;
  maxMs?: number;
  now?: () => number;
}) {
  return assembleProtectedSegment({
    body: opts.body,
    endpoint: opts.endpoint ?? 'chat-completions',
    isEventStream: opts.isEventStream ?? false,
    now: opts.now ?? (() => 0),
    maxBytes: opts.maxBytes ?? 1 << 30,
    maxMs: opts.maxMs ?? 1 << 30,
  });
}

describe('assembleProtectedSegment non-stream', () => {
  it.each(['responses', 'messages'] as const)(
    'extracts text and tool input from %s JSON',
    async (endpoint) => {
      const tool = { id: 'call', name: 'lookup', argumentsText: '{"query":"sample"}' };
      const envelope =
        endpoint === 'responses'
          ? {
              output_text: 'answer',
              output: [
                { type: 'message', content: [{ type: 'output_text', text: 'answer' }] },
                {
                  type: 'function_call',
                  call_id: 'call',
                  name: 'lookup',
                  arguments: tool.argumentsText,
                },
              ],
            }
          : {
              type: 'message',
              content: [
                { type: 'text', text: 'answer' },
                { type: 'tool_use', id: 'call', name: 'lookup', input: { query: 'sample' } },
              ],
            };
      const wire = JSON.stringify(envelope);
      const result = await assemble({ endpoint, body: streamOf([bytesOf(wire)]) });
      expect(result.status).toBe('complete');
      if (result.status !== 'complete') return;
      expect(result.segment.text).toBe('answer');
      expect(result.segment.toolCalls).toEqual([tool]);
      expect(result.segment.replay).toEqual(bytesOf(wire));
    },
  );
  it('does not duplicate Responses text when completion repeats earlier deltas', async () => {
    const events = [
      { type: 'response.output_text.delta', delta: 'answer' },
      {
        type: 'response.completed',
        response: {
          output_text: 'answer',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'answer' }] }],
        },
      },
    ];
    const result = await assemble({
      endpoint: 'responses',
      isEventStream: true,
      body: streamOf([bytesOf(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))]),
    });
    expect(result.status).toBe('complete');
    if (result.status === 'complete') expect(result.segment.text).toBe('answer');
  });
  it('assembles text and complete tool-call arguments from a chat completion JSON body', async () => {
    const body = {
      choices: [
        {
          message: {
            content: 'running ls',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'shell', arguments: '{"cmd":"ls"}' },
              },
            ],
          },
        },
      ],
    };
    const result = await assemble({ body: streamOf([bytesOf(JSON.stringify(body))]) });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.segment.text).toBe('running ls');
    expect(result.segment.toolCalls).toEqual([
      { id: 'call_1', name: 'shell', argumentsText: '{"cmd":"ls"}' },
    ]);
    // replay is exactly the wire bytes the upstream sent.
    expect(new TextDecoder().decode(result.segment.replay)).toBe(JSON.stringify(body));
  });
});

describe('assembleProtectedSegment streaming SSE', () => {
  it('concatenates tool-call argument deltas split across SSE events', async () => {
    const chunk1 = bytesOf(
      `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"{\\"cmd\\":\\""}}]}}]}\n\n`,
    );
    const chunk2 = bytesOf(
      `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ls\\"}"}}]}}]}\n\n`,
    );
    const chunk3 = bytesOf(
      `data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`,
    );
    const result = await assemble({
      body: streamOf([chunk1, chunk2, chunk3]),
      isEventStream: true,
    });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.segment.toolCalls).toEqual([
      { id: 'call_1', name: 'shell', argumentsText: '{"cmd":"ls"}' },
    ]);
  });

  it('holds a partial SSE boundary until the closing blank line arrives', async () => {
    // The event split across two wire chunks must still assemble.
    const first = bytesOf(`data: {"choices":[{"index":0,"delta":{"content":"hello `);
    const second = bytesOf(`world"}}]}\n\n`);
    const result = await assemble({ body: streamOf([first, second]), isEventStream: true });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.segment.text).toBe('hello world');
  });

  it('decodes a multi-byte UTF-8 character split across chunks', async () => {
    const emoji = '🌍';
    const full = bytesOf(`data: {"choices":[{"index":0,"delta":{"content":"hi ${emoji}"}}]}\n\n`);
    // Split mid-codepoint: the 🌍 bytes are 4 bytes, cut in the middle.
    const cut = full.byteLength - 6;
    const head = full.slice(0, cut);
    const tail = full.slice(cut);
    const result = await assemble({ body: streamOf([head, tail]), isEventStream: true });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.segment.text).toBe(`hi ${emoji}`);
  });
});

describe('assembleProtectedSegment caps', () => {
  it.each(['complete', 'too_large', 'incomplete'] as const)(
    'cleans its single timer and abort listener after %s',
    async (outcome) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, 'addEventListener');
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      try {
        const body =
          outcome === 'incomplete'
            ? new ReadableStream<Uint8Array>()
            : streamOf(Array.from({ length: 1000 }, () => bytesOf('data: {}\n\n')));
        const operation = assembleProtectedSegment({
          body,
          endpoint: 'chat-completions',
          isEventStream: true,
          now: Date.now,
          maxBytes: outcome === 'too_large' ? 1 : 100_000,
          maxMs: 1000,
          signal: controller.signal,
        });
        if (outcome === 'incomplete') await vi.advanceTimersByTimeAsync(1000);
        expect((await operation).status).toBe(outcome);
        expect(add).toHaveBeenCalledOnce();
        expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1]);
        expect(vi.getTimerCount()).toBe(0);
        expect(body.locked).toBe(false);
      } finally {
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
  );

  it('returns promptly when cancelling a capped tee branch with an unread client branch', async () => {
    const [observed, client] = streamOf([bytesOf('too large')]).tee();
    const result = await assemble({ body: observed, maxBytes: 1 });
    expect(result.status).toBe('too_large');
    expect(observed.locked).toBe(false);
    await expect(new Response(client).text()).resolves.toBe('too large');
  });

  it('handles a signal aborted before reading and cleans up immediately', async () => {
    const controller = new AbortController();
    controller.abort();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const result = await assembleProtectedSegment({
      body,
      endpoint: 'chat-completions',
      isEventStream: true,
      now: Date.now,
      maxBytes: 100,
      maxMs: 1000,
      signal: controller.signal,
    });
    expect(result.status).toBe('incomplete');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('stops and reports too_large once wire bytes exceed the cap, cancelling upstream', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf('x'.repeat(1000)));
        controller.enqueue(bytesOf('y'.repeat(1000)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const result = await assemble({ body, maxBytes: 1500 });
    expect(result.status).toBe('too_large');
    if (result.status !== 'too_large') return;
    expect(result.byteCount).toBeGreaterThan(1500);
    expect(cancelled).toBe(true);
  });

  it('stops and reports incomplete when the wall-clock budget elapses mid-stream', async () => {
    const clock = fakeClock();
    // A stream that never delivers more after the first chunk.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf('data: {"choices":[{"index":0,"delta":{"content":"a"}}]}\n\n'));
        // Deliberately never closes; the deadline must trip instead.
        clock.tick(60_000);
      },
    });
    const result = await assemble({ body, isEventStream: true, now: clock.now, maxMs: 1000 });
    expect(result.status).toBe('incomplete');
  });

  it('absorbs a trailing SSE event with no blank-line at EOF (R2)', async () => {
    const wire =
      'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[{"delta":{"content":" world","finish_reason":"stop"}}]}';
    const r = await assembleProtectedSegment({
      body: streamOf([bytesOf(wire)]),
      endpoint: 'chat-completions',
      isEventStream: true,
      now: () => 0,
      maxBytes: 1 << 20,
      maxMs: 60_000,
    });
    expect(r.status).toBe('complete');
    if (r.status !== 'complete') return;
    expect(r.segment.text).toBe('hello world');
  });

  it('absorbs a trailing SSE event split by CRLF (\\r\\n) at EOF', async () => {
    const wire =
      'data: {"choices":[{"delta":{"content":"a"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"b"}}]}';
    const r = await assembleProtectedSegment({
      body: streamOf([bytesOf(wire)]),
      endpoint: 'chat-completions',
      isEventStream: true,
      now: () => 0,
      maxBytes: 1 << 20,
      maxMs: 60_000,
    });
    expect(r.status).toBe('complete');
    if (r.status !== 'complete') return;
    expect(r.segment.text).toBe('ab');
  });

  it('merges Responses function_call deltas + completed into one call (R1)', async () => {
    const wire = [
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":""}}\n\n',
      `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"city":"SF' })}\n\n`,
      'event: response.function_call_arguments.done\ndata: {"type":"response.function_call_arguments.done","output_index":0,"arguments":"{\\"city\\":\\"SF\\"}"}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"output":[{"type":"function_call","id":"fc_1","call_id":"call_1","name":"get_weather","arguments":"{\\"city\\":\\"SF\\"}"}]}}\n\n',
    ];
    const r = await assembleProtectedSegment({
      body: streamOf(wire.map(bytesOf)),
      endpoint: 'responses',
      isEventStream: true,
      now: () => 0,
      maxBytes: 1 << 20,
      maxMs: 60_000,
    });
    expect(r.status).toBe('complete');
    if (r.status !== 'complete') return;
    expect(r.segment.toolCalls).toHaveLength(1);
    expect(r.segment.toolCalls[0]!.name).toBe('get_weather');
    expect(r.segment.toolCalls[0]!.argumentsText).toBe('{"city":"SF"}');
  });

  it('honors an external AbortSignal by stopping the read', async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(bs) {
        bs.enqueue(bytesOf('data: {"choices":[{"index":0,"delta":{"content":"a"}}]}\n\n'));
        // Never closes; abort must stop us.
        setTimeout(() => controller.abort(), 20);
      },
    });
    const result = await assembleProtectedSegment({
      body,
      endpoint: 'chat-completions',
      isEventStream: true,
      now: () => 0,
      maxMs: 60_000,
      maxBytes: 1 << 20,
      signal: controller.signal,
    });
    expect(result.status).toBe('incomplete');
  });

  it('never returns partial replay on a capped/incomplete outcome', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf('x'.repeat(2000)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const result = await assemble({ body, maxBytes: 500 });
    expect(result.status).toBe('too_large');
    expect(cancelled).toBe(true);
    if (result.status === 'complete') throw new Error('must not be complete');
  });
});
