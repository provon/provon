import { describe, expect, it } from 'vitest';
import { GatewayAttemptDeadline, responseBoundToDeadline } from './deadline.js';

describe('responseBoundToDeadline', () => {
  it('returns the response unchanged when no idle stream timer is configured', () => {
    const deadline = new GatewayAttemptDeadline({ now: () => 1_000 });
    const response = new Response('untimed');
    const state = new Map<string, unknown>();

    const result = responseBoundToDeadline(response, deadline, state);

    expect(result).toBe(response);
    deadline.settle();
  });

  it('forwards body chunks while preserving status and headers when a stream timer is armed', async () => {
    const deadline = new GatewayAttemptDeadline({ now: () => 1_000, streamIdleTimeoutMs: 100 });
    const response = new Response('chunked-body', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
    const state = new Map<string, unknown>();

    const result = responseBoundToDeadline(response, deadline, state);

    expect(result).not.toBe(response);
    expect(result.status).toBe(200);
    expect(result.headers.get('content-type')).toBe('text/event-stream');
    await expect(result.text()).resolves.toBe('chunked-body');
    deadline.settle();
  });

  it('records an upstream failure origin when the bounded body stream errors', async () => {
    const deadline = new GatewayAttemptDeadline({ now: () => 1_000, streamIdleTimeoutMs: 100 });
    const upstreamError = new Error('upstream stream broke');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(upstreamError);
      },
    });
    const response = new Response(body, { status: 200 });
    const state = new Map<string, unknown>();

    const result = responseBoundToDeadline(response, deadline, state);

    await expect(result.text()).rejects.toBe(upstreamError);
    expect(state.get('gateway.stream.failure_origin')).toBe('upstream');
    deadline.settle();
  });
});
