import { describe, expect, it, vi } from 'vitest';
import { createTraceDetailSession } from './detail-session.svelte';
import type { ApiClient } from '$lib/api/client';
import type { TrajectoryStepContentRef } from '@provon/observability/conversation/trajectory-outline';

function contentRef(index: number): TrajectoryStepContentRef {
  return {
    currentSpan: { traceId: 'trace-1', spanId: `span-${index}` },
    previousSpan:
      index === 0
        ? null
        : {
            traceId: index === 1 ? 'trace-previous' : 'trace-1',
            spanId: `span-${index - 1}`,
          },
  };
}

/** Let the queued microtask flush and the resulting promise chain settle. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function fulfillingContents(body: { refs: TrajectoryStepContentRef[] }): Record<string, unknown> {
  const contents: Record<string, unknown> = {};
  for (const ref of body.refs) {
    contents[`${ref.currentSpan.traceId}:${ref.currentSpan.spanId}`] = {
      input_messages: [],
      output_messages: [],
    };
  }
  return contents;
}

function fulfillingClient() {
  const bodies: Array<{ refs: TrajectoryStepContentRef[] }> = [];
  const post = vi.fn((_path: string, body: { refs: TrajectoryStepContentRef[] }) => {
    bodies.push(body);
    return Promise.resolve({ contents: fulfillingContents(body) });
  });
  const session = createTraceDetailSession({ post } as unknown as ApiClient);
  return { session, post, bodies };
}

/** First request stays pending until resolved manually; later ones fulfill. */
function deferredClient() {
  const bodies: Array<{ refs: TrajectoryStepContentRef[] }> = [];
  let calls = 0;
  let resolveFirst: (value: { contents: Record<string, unknown> }) => void = () => undefined;
  const first = new Promise<{ contents: Record<string, unknown> }>((resolve) => {
    resolveFirst = resolve;
  });
  const post = vi.fn((_path: string, body: { refs: TrajectoryStepContentRef[] }) => {
    bodies.push(body);
    calls += 1;
    if (calls === 1) return first;
    return Promise.resolve({ contents: fulfillingContents(body) });
  });
  const session = createTraceDetailSession({ post } as unknown as ApiClient);
  return {
    session,
    post,
    bodies,
    resolveFirst: () => resolveFirst({ contents: {} }),
  };
}

describe('trace detail session deferred content', () => {
  it('chunks an expand-all queue into batches no larger than the 64-ref cap', async () => {
    const { session, post, bodies } = fulfillingClient();

    for (let index = 0; index < 302; index += 1) {
      session.ensureStepContent(contentRef(index));
    }
    await settle();

    expect(post).toHaveBeenCalledTimes(5);
    expect(bodies.map((body) => body.refs.length)).toEqual([64, 64, 64, 64, 46]);
    expect(bodies.every((body) => body.refs.length <= 64)).toBe(true);
    expect(bodies[0]?.refs[1]?.previousSpan).toEqual({
      traceId: 'trace-previous',
      spanId: 'span-0',
    });
    expect(session.contentError).toBeNull();
    expect(session.stepContent('trace-1', 'span-0')).not.toBeNull();
    expect(session.stepContent('trace-1', 'span-301')).not.toBeNull();
  });

  it('settles failed keys and never re-requests them from repeated render effects', async () => {
    const post = vi.fn().mockRejectedValue(new Error('network down'));
    const session = createTraceDetailSession({ post } as unknown as ApiClient);

    // 130 refs would be three oversized batches if not chunked; here they all fail.
    for (let index = 0; index < 130; index += 1) {
      session.ensureStepContent(contentRef(index));
    }
    await settle();

    expect(post).toHaveBeenCalledTimes(3);
    expect(
      post.mock.calls.every((call) => (call[1] as { refs: unknown[] }).refs.length <= 64),
    ).toBe(true);
    expect(session.contentError).toBe('network down');
    expect(session.isContentFailed('trace-1', 'span-0')).toBe(true);

    // Simulate the TrajectoryPane render $effect re-running after state changes:
    // settled (failed) keys must be skipped, so no request storm follows.
    for (let run = 0; run < 4; run += 1) {
      for (let index = 0; index < 130; index += 1) {
        session.ensureStepContent(contentRef(index));
      }
    }
    await settle();
    expect(post).toHaveBeenCalledTimes(3);

    // A manual retry re-enqueues the failed keys (three more batches).
    post.mockImplementation((_path: string, body: { refs: TrajectoryStepContentRef[] }) => {
      const contents: Record<string, unknown> = {};
      for (const ref of body.refs) {
        contents[`${ref.currentSpan.traceId}:${ref.currentSpan.spanId}`] = {
          input_messages: [],
          output_messages: [],
        };
      }
      return Promise.resolve({ contents });
    });
    session.retryFailedContent();
    await settle();

    expect(post).toHaveBeenCalledTimes(6);
    expect(session.contentError).toBeNull();
    expect(session.isContentFailed('trace-1', 'span-0')).toBe(false);
    expect(session.stepContent('trace-1', 'span-0')).not.toBeNull();
  });

  it('never overlaps flushes: refs arriving during an in-flight batch drain once after it settles', async () => {
    const { session, post, bodies, resolveFirst } = deferredClient();

    session.ensureStepContent(contentRef(0));
    await Promise.resolve();
    await Promise.resolve();
    expect(post).toHaveBeenCalledTimes(1);

    // Simulate a fast scroll firing many intersections while the first
    // request is still pending: they must accumulate, never fire concurrently.
    for (let index = 1; index <= 150; index += 1) {
      session.ensureStepContent(contentRef(index));
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(post).toHaveBeenCalledTimes(1);

    resolveFirst();
    await settle();

    // One trailing flush drains the 150 accumulated refs, chunked to the cap.
    expect(post).toHaveBeenCalledTimes(4);
    expect(bodies.slice(1).map((body) => body.refs.length)).toEqual([64, 64, 22]);
    expect(session.contentError).toBeNull();
  });
});
