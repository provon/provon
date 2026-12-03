/**
 * When an upstream attempt is allowed to be cancelled, and why.
 *
 * A gateway request has two phases with different time semantics, and one wall
 * clock cannot serve both. Sending the request and waiting for response headers
 * is bounded work: if it has not finished by the request deadline, nothing is
 * coming. Streaming the response body is not bounded — a long reasoning
 * completion legitimately takes minutes, and it is *progress*, not latency, that
 * distinguishes a healthy stream from a hung one. Applying the request deadline
 * to the body therefore truncates correct responses mid-token, after the client
 * has already been told the request succeeded.
 *
 * So the deadline governs the headers phase, and the body phase is governed by
 * an idle timeout that resets on every chunk. A third reason cuts across both:
 * the client going away, which should release the upstream immediately in either
 * phase rather than let it bill out a response nobody will read.
 */
export type GatewayAttemptCancelReason = 'deadline' | 'stream_idle' | 'client_disconnected';

/** Cancellation that the gateway itself decided, as opposed to an upstream fault. */
export class GatewayAttemptCancelledError extends Error {
  constructor(readonly reason: GatewayAttemptCancelReason) {
    super(cancelMessage(reason));
    this.name = 'GatewayAttemptCancelledError';
  }
}

/**
 * Message text for a cancellation.
 *
 * `deadline` and `stream_idle` say "timed out" deliberately:
 * `classifyNetworkError` reads the message to separate `upstream_timeout` from a
 * generic `network_error`, and both of these are genuinely timeouts.
 * `client_disconnected` must not contain that wording — the upstream did not
 * misbehave, so it must not be classified as a timeout and must not count
 * against the target's health.
 */
function cancelMessage(reason: GatewayAttemptCancelReason): string {
  if (reason === 'deadline') return 'gateway request deadline exceeded before response headers';
  if (reason === 'stream_idle') return 'gateway upstream stream timed out while idle';
  return 'client disconnected before the gateway response completed';
}

export function isClientDisconnect(error: unknown): boolean {
  return error instanceof GatewayAttemptCancelledError && error.reason === 'client_disconnected';
}

export interface GatewayAttemptDeadlineOptions {
  /** Absolute time by which response headers must have arrived. */
  deadlineMs?: number;
  /** Per-attempt cap from upstream configuration, applied to the headers phase. */
  attemptTimeoutMs?: number;
  /** Maximum gap between response body chunks. Omit to leave the body untimed. */
  streamIdleTimeoutMs?: number;
  /** The caller's own signal; aborting it cancels the attempt in either phase. */
  clientSignal?: AbortSignal | null;
  now: () => number;
}

/**
 * Owns one attempt's cancellation for its whole lifetime.
 *
 * The headers phase and the body phase share a single `AbortController` because
 * they share one upstream connection: `fetch` keeps honouring the signal it was
 * given after it resolves, so the same controller that bounds the headers can
 * later tear down a stalled body. What changes between phases is only which
 * timer is armed, which is why `startStreaming()` exists — it disarms the
 * deadline and arms the idle timer in one step, at the moment headers arrive.
 */
export class GatewayAttemptDeadline {
  private readonly controller = new AbortController();
  private readonly options: GatewayAttemptDeadlineOptions;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private clientAbortListener: (() => void) | null = null;
  private settled = false;

  constructor(options: GatewayAttemptDeadlineOptions) {
    this.options = options;
    this.watchClientDisconnect(options.clientSignal);
    this.armHeadersTimer();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Hands the body phase its own timer.
   *
   * Returns a stream that resets the idle timer on each chunk, or null when the
   * response has no body or no idle timeout is configured — in which case the
   * caller forwards the original body untouched and the deadline is simply
   * disarmed.
   */
  startStreaming(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> | null {
    this.clearTimer();
    const idleTimeoutMs = this.options.streamIdleTimeoutMs;
    if (!body || !idleTimeoutMs || idleTimeoutMs <= 0) return null;

    this.armIdleTimer(idleTimeoutMs);
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          this.armIdleTimer(idleTimeoutMs);
          controller.enqueue(chunk);
        },
        flush: () => this.settle(),
      }),
    );
  }

  /** Error payloads are bounded reads, even for internal calls without a deadline. */
  startErrorBody(): void {
    this.clearTimer();
    if (this.settled) return;
    const bounds = [this.headersTimeoutMs(), this.options.streamIdleTimeoutMs].filter(
      (value): value is number => value !== null && value !== undefined,
    );
    if (bounds.length === 0) return;
    const timeoutMs = Math.min(...bounds);
    if (timeoutMs <= 0) this.cancel('deadline');
    else this.timer = setTimeout(() => this.cancel('deadline'), timeoutMs);
  }

  /** Releases timers and listeners once the attempt can no longer be cancelled. */
  settle(): void {
    if (this.settled) return;
    this.settled = true;
    this.clearTimer();
    if (this.clientAbortListener && this.options.clientSignal) {
      this.options.clientSignal.removeEventListener('abort', this.clientAbortListener);
      this.clientAbortListener = null;
    }
  }

  private watchClientDisconnect(clientSignal: AbortSignal | null | undefined): void {
    if (!clientSignal) return;
    if (clientSignal.aborted) {
      this.cancel('client_disconnected');
      return;
    }
    this.clientAbortListener = () => this.cancel('client_disconnected');
    clientSignal.addEventListener('abort', this.clientAbortListener, { once: true });
  }

  /**
   * Arms the headers-phase timer from whichever bound is nearer.
   *
   * An already-expired deadline aborts immediately rather than throwing, so a
   * fallback chain that has run out of time reports a cancelled attempt like any
   * other failure instead of escaping as an unclassified exception.
   */
  private armHeadersTimer(): void {
    const timeoutMs = this.headersTimeoutMs();
    if (timeoutMs === null) return;
    if (timeoutMs <= 0) {
      this.cancel('deadline');
      return;
    }
    this.timer = setTimeout(() => this.cancel('deadline'), timeoutMs);
  }

  private headersTimeoutMs(): number | null {
    const bounds: number[] = [];
    if (this.options.attemptTimeoutMs) bounds.push(this.options.attemptTimeoutMs);
    if (this.options.deadlineMs !== undefined) {
      bounds.push(this.options.deadlineMs - this.options.now());
    }
    return bounds.length > 0 ? Math.min(...bounds) : null;
  }

  private armIdleTimer(idleTimeoutMs: number): void {
    if (this.settled) return;
    this.clearTimer();
    this.timer = setTimeout(() => this.cancel('stream_idle'), idleTimeoutMs);
  }

  private cancel(reason: GatewayAttemptCancelReason): void {
    if (this.settled) return;
    this.settle();
    this.controller.abort(new GatewayAttemptCancelledError(reason));
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * Hands the response body to the deadline so the streaming phase runs under an
 * idle timeout instead of the request deadline. Returns the response unchanged
 * when the deadline has no timer to arm, keeping bodyless and untimed responses
 * free of a needless stream hop.
 */
export function responseBoundToDeadline(
  response: Response,
  deadline: GatewayAttemptDeadline,
  state: Map<string, unknown>,
): Response {
  const source = deadline.startStreaming(response.body);
  if (!source) return response;
  const reader = source.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (error) {
        if (state.get('gateway.stream.failure_origin') !== 'platform')
          state.set('gateway.stream.failure_origin', 'upstream');
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
