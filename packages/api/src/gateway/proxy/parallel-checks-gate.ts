import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { GuardrailDecision } from '@provon/guardrails/types';
import { guardrailBlockResponse } from '../plugins/guardrails/block-response.js';
import { extractResponseMetadata } from '@provon/gateway/request/metadata';
import type { GatewayUsage } from '@provon/gateway/usage/types';
import type { HandleGatewayRequestInput } from './dependencies.js';
import { executeGatewayAttempts } from './attempt-execution.js';
import {
  GUARDRAIL_STATE,
  guardrailDecisionsOf,
  recordGuardrailParallelChecks,
  slowGateEntries,
  type GuardrailParallelChecksState,
  type SlowGateResult,
} from '../plugins/guardrails/state.js';

const PROTECTED_SUFFIXES = ['/chat/completions', '/responses', '/messages'];

/**
 * Bounds for draining an aborted upstream body to recover its usage numbers:
 * the same byte budget the gateway uses for response inspection, and a short
 * wall-clock bound so the block decision never waits on a half-open stream.
 */
const BLOCK_USAGE_CAPTURE_MAX_MS = 500;
const BLOCK_USAGE_CAPTURE_MAX_BYTES = 2 * 1024 * 1024;

type GateEligibility =
  | { mayRace: true }
  | { mayRace: false; reason: NonNullable<GuardrailParallelChecksState['barrierReason']> };

/**
 * Decide whether the slow gate may truly race the upstream. Anything that
 * rewrites the request (transform), or an endpoint that cannot be protected
 * afterwards, forces a barrier: the gate settles before the first upstream
 * byte.
 */
function gateEligibility(ctx: GatewayPipelineContext): GateEligibility {
  if (!PROTECTED_SUFFIXES.some((suffix) => ctx.path.endsWith(suffix))) {
    return { mayRace: false, reason: 'unprotected_endpoint' };
  }
  // A transform decision rewrites the request body before the upstream call;
  // the gate must settle first so the rewritten body is what gets sent.
  const transformFired = guardrailDecisionsOf(ctx).some(
    (decision) => decision.action === 'transform',
  );
  const configuredTransform = (ctx.runtimeSnapshot?.plugins ?? []).some(
    (plugin) => plugin.config?.action === 'transform',
  );
  if (transformFired || configuredTransform) return { mayRace: false, reason: 'transform_rule' };
  return { mayRace: true };
}

/**
 * Run the deferred slow input guards against the upstream attempt.
 *
 * Barrier mode awaits the full gate before fetching anything. Race mode
 * starts both concurrently: a gate block aborts the upstream and substitutes
 * the 409 with zero client bytes leaked; gate allow hands the live response
 * through. Consumed upstream usage is always captured for settlement.
 */
export async function executeGatewayAttemptsWithGate(
  input: HandleGatewayRequestInput,
  ctx: GatewayPipelineContext,
  plugins: readonly GatewayPlugin[],
): Promise<void> {
  const entries = slowGateEntries(ctx);
  if (entries.length === 0) {
    await executeGatewayAttempts(input, ctx, plugins);
    return;
  }

  const eligibility = gateEligibility(ctx);

  if (!eligibility.mayRace) {
    const result = await settleGate(entries.map((entry) => entry.promise));
    recordGuardrailParallelChecks(ctx, {
      raced: false,
      barrierReason: eligibility.reason,
      failOpen: result.failOpen,
    });
    if (result.blocked && result.decision) {
      // Barrier: the gate settled before any upstream byte.
      substituteBlockResponse(ctx, result.decision, 'blocked_before_upstream');
    } else {
      await executeGatewayAttempts(input, ctx, plugins);
    }
    return;
  }

  const abort = new AbortController();
  ctx.state.set(GUARDRAIL_STATE.gateAbort, abort);

  const gate = settleGate(entries.map((entry) => entry.promise));
  const attempts: Promise<{ error?: unknown }> = executeGatewayAttempts(input, ctx, plugins).then(
    () => ({}),
    (error: unknown) => ({ error }),
  );

  const race = await Promise.race([
    gate.then((result) => ({ gate: result })),
    attempts.then(() => ({ attempts: true as const })),
  ]);
  const gateResult = 'gate' in race ? race.gate : await gate;

  if (gateResult.blocked && gateResult.decision) {
    // Gate block (whether it settled first or the upstream returned first):
    // grab any quickly-available usage, cancel the upstream, let the attempt
    // settle, then substitute the 409 with zero client bytes leaked.
    await captureBlockUsage(ctx);
    abort.abort();
    await attempts.catch(() => undefined);
    recordGuardrailParallelChecks(ctx, {
      raced: true,
      barrierReason: null,
      failOpen: gateResult.failOpen,
    });
    substituteBlockResponse(
      ctx,
      gateResult.decision,
      'gate' in race ? 'gate_first' : 'upstream_first',
    );
    return;
  }

  recordGuardrailParallelChecks(ctx, {
    raced: true,
    barrierReason: null,
    failOpen: gateResult.failOpen,
  });
  // Gate allowed; the attempt result (success or its own error) stands.
  const attemptResult = await attempts;
  if (attemptResult.error) throw attemptResult.error;
}

interface SettledGate extends SlowGateResult {
  /**
   * An unexpected gate throw (not a checker failure the gate already owns) is
   * an implementation fault: traffic fails open, but the fail-open outcome is
   * recorded for alerting rather than disappearing silently.
   */
  failOpen: boolean;
}

async function settleGate(promises: Promise<SlowGateResult>[]): Promise<SettledGate> {
  const settled = await Promise.allSettled(promises);
  const results = settled.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  );
  return {
    ...(results.find((result) => result.blocked && result.decision) ?? { blocked: false }),
    failOpen: settled.some((result) => result.status === 'rejected'),
  };
}

function substituteBlockResponse(
  ctx: GatewayPipelineContext,
  decision: GuardrailDecision,
  timing: 'gate_first' | 'upstream_first' | 'blocked_before_upstream',
): void {
  if (decision.evidence) decision.evidence['provon.guard.parallel'] = timing;
  const response = guardrailBlockResponse({
    decision,
    decisions: guardrailDecisionsOf(ctx),
    requestId: ctx.requestId,
  });
  ctx.response = response;
  // Preserve the real attempt record so the upstream call stays visible in
  // trace spans and telemetry; only the delivered response is substituted.
  if (ctx.execution) {
    ctx.execution = { ...ctx.execution, response };
  } else {
    const attempt = ctx.attempts[0];
    if (attempt) {
      ctx.execution = {
        response,
        attempt,
        upstreamUrl: '',
        responseShape: attempt.provider,
        attemptSpans: [],
      };
    }
  }
}

/**
 * Best-effort capture of upstream usage when a racing gate blocks, so served
 * tokens are still settled. The client response was never delivered, so
 * cloning is safe.
 *
 * The clone body is pumped chunk-by-chunk instead of read with `text()`: a
 * streamed SSE body never completes before abort, but its final usage frame
 * may already be on the wire, and extracting per chunk surfaces it. The pump
 * is hard-bounded in bytes (the gateway's existing response-inspection
 * budget) and time (the block must not wait on a half-open stream).
 */
async function captureBlockUsage(ctx: GatewayPipelineContext): Promise<void> {
  const response = ctx.execution?.response;
  const provider = ctx.execution?.attempt.provider;
  if (!response || !provider || ctx.state.get(GUARDRAIL_STATE.blockUsage)) return;
  const usage = await drainUsage(response, provider);
  if (usage) ctx.state.set(GUARDRAIL_STATE.blockUsage, usage);
}

type StreamChunk = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>;

async function drainUsage(response: Response, provider: string): Promise<GatewayUsage | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const clone = response.clone();
    if (!clone.body) {
      const bodyText = await boundedText(clone.text());
      return bodyText === null ? null : (extractResponseMetadata(provider, bodyText).usage ?? null);
    }
    reader = clone.body.getReader();
    const deadline = new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), BLOCK_USAGE_CAPTURE_MAX_MS);
    });
    const readChunk = (): Promise<StreamChunk | null> =>
      reader!.read().then(
        (result) => result,
        () => null,
      );
    let pending: Promise<StreamChunk | null> = readChunk();
    let received = 0;
    let bodyText = '';
    for (;;) {
      const outcome = await Promise.race([pending, deadline]);
      if (outcome === null || outcome.done) {
        // Timeout, abort error, stream failure, or end: use what arrived.
        break;
      }
      received += outcome.value.byteLength;
      bodyText += new TextDecoder().decode(outcome.value, { stream: true });
      const usage = extractResponseMetadata(provider, bodyText).usage;
      if (usage) return usage;
      if (received >= BLOCK_USAGE_CAPTURE_MAX_BYTES) break;
      pending = readChunk();
    }
    return extractResponseMetadata(provider, bodyText).usage ?? null;
  } catch {
    // Extraction must never change the blocking verdict.
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
    reader?.cancel().catch(() => undefined);
  }
}

async function boundedText(textPromise: Promise<string>): Promise<string | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      textPromise,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), BLOCK_USAGE_CAPTURE_MAX_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
