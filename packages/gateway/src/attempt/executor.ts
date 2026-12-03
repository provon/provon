import type { OTelSpan } from '@provon/telemetry-schema';
import type { ModelPrice } from '@provon/model-pricing/types';
import {
  attemptFailureSummary,
  circuitOpenResponse,
  gatewayFailureResponse,
  jsonFailureResponse,
  providerErrorMessage,
  providerFetchFailedResponse,
  readResponseTextWithLimit,
  type AttemptFailureSummary,
} from './response.js';
import { headersForForwardedBody, headersForKnownBody } from '../http/headers.js';
import { attemptPhasePipeline, hasStreamPlugins, streamPhasePipeline } from './pipelines.js';
import { attemptSpan } from '../telemetry/attempt.js';
import { GatewayAttemptDeadline, isClientDisconnect, responseBoundToDeadline } from './deadline.js';
import {
  MAX_GATEWAY_REDIRECTS,
  headersWithoutCrossOriginCredentials,
  isGatewayRedirectStatus,
  redirectChangesMethodToGet,
} from './redirect-policy.js';
import { GatewayCircuitBreaker } from './circuit-breaker.js';
import {
  classifyNetworkError,
  classifyProviderError,
  type GatewayErrorClassification,
} from './error-classification.js';
import { extractProviderErrorType } from '../request/metadata.js';
import { shouldFallbackOnNetworkError, shouldFallbackOnStatus } from './fallback-policy.js';
import {
  GatewayProviderDriverNotRegisteredError,
  providerTranslationForAttempt,
} from '../providers/translator.js';
import { GatewayRequestRejectedError } from '../request/error.js';
import {
  defaultGatewayProviderRegistry,
  type GatewayProviderRegistry,
} from '../providers/registry.js';
import { parseRetryAfterMs } from '../http/retry-after.js';
import { retryDecisionForNetworkError, retryDecisionForStatus } from './retry-policy.js';
import {
  assertAllowedGatewayOutboundUrl,
  type GatewayBaseUrlPolicy,
} from '../providers/base-url-policy.js';
import type {
  GatewayTargetStateEntityRef,
  GatewayTargetStateStore,
} from '../routing/target-state.js';
import type { GatewayContextAttributes } from '../request/context.js';
import type { GatewayParsedRequest } from '../request/parse.js';
import {
  GATEWAY_ATTEMPT_PHASES,
  GATEWAY_STREAM_PHASES,
  type GatewayAttemptPhase,
  type GatewayAttemptPipelineContext,
  type GatewayAttemptPipelineOutcome,
  type GatewayPipelineContext,
  type GatewayPlugin,
  type GatewayStreamChunkContext,
  type GatewayStreamPhase,
} from '../request/pipeline.js';
import type { GatewayAttempt, GatewayAttemptResult, GatewayPreparedRequest } from './types.js';
import type { GatewayModelUsageHook } from '../usage/types.js';

export interface GatewayAttemptExecutorOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Mints an attempt's span id.
   *
   * `attempt` alone identifies an attempt only within one request. Span ids must
   * be unique per trace, and a trace can span many requests, so the owning
   * request's span id scopes the result.
   */
  generateSpanId?: (attempt: GatewayAttempt, requestSpanId: string) => string;
  circuitBreaker?: GatewayCircuitBreaker;
  targetStateStore?: GatewayTargetStateStore;
  targetStateWriteMode?: GatewayTargetStateWriteMode;
  modelUsageHook?: GatewayModelUsageHook;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
  maxProviderErrorBodyBytes?: number;
  /**
   * Maximum gap allowed between response body chunks. This is what bounds the
   * streaming phase; the request deadline must not, because a long completion is
   * slow rather than stalled for as long as chunks keep arriving.
   */
  streamIdleTimeoutMs?: number;
}

export type GatewayTargetStateWriteMode = 'none' | 'outcome' | 'full';

export interface GatewayAttemptExecutorInput {
  attempts: GatewayAttempt[];
  request: Request;
  requestBodyText: string;
  requestBodyBytes?: Uint8Array;
  method: string;
  bodyAllowed: boolean;
  requestId: string;
  organizationId: string;
  projectId: string;
  traceId: string;
  parentSpanId: string;
  contextAttributes?: GatewayContextAttributes;
  pipelineContext?: GatewayPipelineContext;
  attemptPlugins?: readonly GatewayPlugin[];
  pricingModels?: readonly ModelPrice[];
  loadPricingModels?: () => Promise<readonly ModelPrice[] | undefined>;
  parsedRequest?: GatewayParsedRequest;
  /** Absolute time by which response headers must arrive. Does not bound the body. */
  deadlineMs?: number;
  /** Aborted when the caller goes away, releasing the upstream immediately. */
  clientSignal?: AbortSignal | null;
  runBackgroundTask?: (task: Promise<void>) => void;
}

const DEFAULT_PROVIDER_ERROR_BODY_CAPTURE_BYTES = 256 * 1024;
/**
 * Default maximum gap between response body chunks. Generous enough that a model
 * thinking between tokens is never mistaken for a hung connection, short enough
 * that a genuinely dead stream does not hold its slot indefinitely.
 */
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000;
/**
 * Status and error type for an attempt the caller abandoned. 499 follows nginx's
 * convention and keeps these out of the 5xx error rate: the gateway and the
 * upstream both behaved correctly.
 */
const CLIENT_DISCONNECTED_ERROR_TYPE = 'provon.gateway_client_disconnected';
const defaultFetch: typeof fetch = (input, init) => fetch(input, init);

export class GatewayAttemptExecutor {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly generateSpanId: (attempt: GatewayAttempt, requestSpanId: string) => string;
  private readonly circuitBreaker?: GatewayCircuitBreaker;
  private readonly targetStateStore?: GatewayTargetStateStore;
  private readonly targetStateWriteMode: GatewayTargetStateWriteMode;
  private readonly modelUsageHook?: GatewayModelUsageHook;
  private readonly baseUrlPolicy: GatewayBaseUrlPolicy;
  private readonly providerRegistry: GatewayProviderRegistry;
  private readonly maxProviderErrorBodyBytes: number;
  private readonly streamIdleTimeoutMs: number;

  constructor(opts: GatewayAttemptExecutorOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? defaultFetch;
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.generateSpanId =
      opts.generateSpanId ??
      ((attempt, requestSpanId) =>
        `${requestSpanId}${attempt.index.toString(16).padStart(2, '0')}${attempt.provider}`);
    this.circuitBreaker = opts.circuitBreaker;
    this.targetStateStore = opts.targetStateStore;
    this.targetStateWriteMode = opts.targetStateWriteMode ?? 'outcome';
    this.modelUsageHook = opts.modelUsageHook;
    this.providerRegistry = opts.providerRegistry ?? defaultGatewayProviderRegistry;
    this.baseUrlPolicy = {
      ...(opts.baseUrlPolicy ?? {}),
      providerRegistry: opts.baseUrlPolicy?.providerRegistry ?? this.providerRegistry,
    };
    this.maxProviderErrorBodyBytes =
      opts.maxProviderErrorBodyBytes ?? DEFAULT_PROVIDER_ERROR_BODY_CAPTURE_BYTES;
    this.streamIdleTimeoutMs = opts.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  }

  async execute(input: GatewayAttemptExecutorInput): Promise<GatewayAttemptResult> {
    const spans: OTelSpan[] = [];
    const attemptFailures: AttemptFailureSummary[] = [];
    const attemptState = new Map<string, unknown>();
    let lastFailure: {
      response: Response;
      attempt: GatewayAttempt;
      prepared: GatewayPreparedRequest;
    } | null = null;

    for (const attempt of input.attempts) {
      let adapter;
      try {
        adapter = providerTranslationForAttempt(attempt, this.providerRegistry);
      } catch (error) {
        if (!(error instanceof GatewayProviderDriverNotRegisteredError)) throw error;
        input.pipelineContext?.state.set('gateway.request.platform_error', true);
        return {
          response: jsonFailureResponse(500, error.code, error.message),
          attempt,
          upstreamUrl: attempt.upstream.baseUrl ?? '',
          responseShape: attempt.provider,
          attemptSpans: spans,
        };
      }
      let prepared: GatewayPreparedRequest;
      try {
        prepared = adapter.prepare({
          attempt,
          requestUrl: input.request.url,
          incomingHeaders: input.request.headers,
          bodyText: input.requestBodyText,
          ...(input.requestBodyBytes ? { bodyBytes: input.requestBodyBytes } : {}),
          ...(input.parsedRequest ? { parsedRequest: input.parsedRequest } : {}),
        });
      } catch (error) {
        if (!(error instanceof GatewayRequestRejectedError)) throw error;
        return {
          response: jsonFailureResponse(error.status, error.code, error.message),
          attempt,
          upstreamUrl: attempt.upstream.baseUrl ?? '',
          responseShape: 'openai',
          attemptSpans: spans,
        };
      }
      const attemptCtx = this.createAttemptContext(input, attempt, prepared, attemptState);

      await this.runAttemptPhase(input, attemptCtx, 'before_attempt');
      const beforeAttemptResponse = await this.resultFromPluginResponse(input, attemptCtx, spans);
      if (beforeAttemptResponse) return beforeAttemptResponse;

      if (attemptCtx.skipAttempt) {
        const skippedAtMs = this.now();
        const errorType = 'provon.gateway_attempt_skipped';
        const errorMessage = attemptCtx.skipAttempt.reason ?? 'gateway attempt skipped by plugin';
        const response =
          attemptCtx.skipAttempt.response ?? jsonFailureResponse(503, errorType, errorMessage);
        const status = response.status || 503;
        spans.push(
          attemptSpan({
            attempt,
            prepared: attemptCtx.prepared,
            traceId: input.traceId,
            parentSpanId: input.parentSpanId,
            spanId: this.generateSpanId(attempt, input.parentSpanId),
            startedAtMs: skippedAtMs,
            endedAtMs: skippedAtMs,
            status,
            method: input.method,
            errorType,
            errorMessage,
            contextAttributes: input.contextAttributes,
          }),
        );
        attemptFailures.push(
          attemptFailureSummary({
            attempt,
            status,
            errorType,
            errorMessage,
          }),
        );
        attemptCtx.outcome = attemptOutcome({
          status,
          errorType,
          errorMessage,
          retryCount: 0,
          startedAtMs: skippedAtMs,
          endedAtMs: skippedAtMs,
          response: response.clone(),
        });
        attemptCtx.shouldFallback = attemptCtx.shouldFallback ?? true;
        await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
        if (attemptCtx.response) {
          return this.resultFromResponse(input, attemptCtx, spans, attemptCtx.response);
        }
        lastFailure = {
          response,
          attempt,
          prepared: attemptCtx.prepared,
        };
        if (attemptCtx.shouldFallback) continue;
        break;
      }

      const runtimeDecision = await this.shouldAttemptRuntimeTarget(input, attempt);
      if (runtimeDecision && !runtimeDecision.allowed) {
        const skippedAtMs = this.now();
        const errorType = `provon.gateway_target_${runtimeDecision.availability}`;
        const errorMessage =
          runtimeDecision.reason ?? `gateway target is ${runtimeDecision.availability}`;
        spans.push(
          attemptSpan({
            attempt,
            prepared: attemptCtx.prepared,
            traceId: input.traceId,
            parentSpanId: input.parentSpanId,
            spanId: this.generateSpanId(attempt, input.parentSpanId),
            startedAtMs: skippedAtMs,
            endedAtMs: skippedAtMs,
            status: 503,
            method: input.method,
            errorType,
            errorMessage,
            contextAttributes: input.contextAttributes,
          }),
        );
        attemptFailures.push(
          attemptFailureSummary({
            attempt,
            status: 503,
            errorType,
            errorMessage,
          }),
        );
        attemptCtx.outcome = attemptOutcome({
          status: 503,
          errorType,
          errorMessage,
          retryCount: 0,
          startedAtMs: skippedAtMs,
          endedAtMs: skippedAtMs,
          response: jsonFailureResponse(503, errorType, errorMessage),
        });
        attemptCtx.shouldFallback = attemptCtx.shouldFallback ?? true;
        await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
        if (attemptCtx.response) {
          return this.resultFromResponse(input, attemptCtx, spans, attemptCtx.response);
        }
        lastFailure = {
          response: jsonFailureResponse(503, errorType, errorMessage),
          attempt,
          prepared: attemptCtx.prepared,
        };
        if (attemptCtx.shouldFallback) continue;
        break;
      }

      if (this.circuitBreaker) {
        const allowed = await this.circuitBreaker.shouldAttempt(
          attempt.circuitKey,
          attempt.upstream.circuitBreakerPolicy,
        );
        if (!allowed) {
          const skippedAtMs = this.now();
          spans.push(
            attemptSpan({
              attempt,
              prepared: attemptCtx.prepared,
              traceId: input.traceId,
              parentSpanId: input.parentSpanId,
              spanId: this.generateSpanId(attempt, input.parentSpanId),
              startedAtMs: skippedAtMs,
              endedAtMs: skippedAtMs,
              status: 503,
              method: input.method,
              errorType: 'provon.gateway_circuit_open',
              errorMessage: 'circuit breaker open for upstream target',
              contextAttributes: input.contextAttributes,
            }),
          );
          attemptFailures.push(
            attemptFailureSummary({
              attempt,
              status: 503,
              errorType: 'provon.gateway_circuit_open',
              errorMessage: 'circuit breaker open for upstream target',
            }),
          );
          attemptCtx.outcome = attemptOutcome({
            status: 503,
            errorType: 'provon.gateway_circuit_open',
            errorMessage: 'circuit breaker open for upstream target',
            retryCount: 0,
            startedAtMs: skippedAtMs,
            endedAtMs: skippedAtMs,
            response: circuitOpenResponse(),
          });
          attemptCtx.shouldFallback = attemptCtx.shouldFallback ?? true;
          await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
          if (attemptCtx.response) {
            return this.resultFromResponse(input, attemptCtx, spans, attemptCtx.response);
          }
          lastFailure = {
            response: circuitOpenResponse(),
            attempt,
            prepared: attemptCtx.prepared,
          };
          if (attemptCtx.shouldFallback) continue;
          break;
        }
      }

      const startedAtMs = this.now();

      await this.recordTargetRuntimeStart(input, attempt);
      const result = await this.fetchAttemptWithRetries(
        input,
        attempt,
        attemptCtx.prepared,
        attemptCtx,
      );
      const responseHeadersAtMs = Math.max(this.now(), startedAtMs);

      if ('error' in result) {
        const endedAtMs = responseHeadersAtMs;
        const errorClassification = classifyNetworkError({
          provider: attempt.provider,
          message: result.error,
        });
        // A caller hanging up says nothing about the upstream, so it must not
        // trip the breaker, degrade the target, or fall through to another
        // provider — there is no longer anyone to serve.
        if (!result.clientDisconnected) {
          await this.recordCircuitOutcome(attempt, { networkError: true });
          this.recordTargetRuntimeOutcome(input, attempt, {
            networkError: true,
            errorType: errorClassification.code,
            errorClassification,
            latencyMs: endedAtMs - startedAtMs,
          });
        }
        const shouldFallback =
          !result.clientDisconnected &&
          shouldFallbackOnNetworkError(attempt.upstream.fallbackPolicy);
        const status = result.clientDisconnected ? 499 : 502;
        const errorType = result.clientDisconnected
          ? CLIENT_DISCONNECTED_ERROR_TYPE
          : errorClassification.code;
        const failureResponse = result.clientDisconnected
          ? jsonFailureResponse(status, errorType, result.error)
          : providerFetchFailedResponse(result.error);
        spans.push(
          attemptSpan({
            attempt,
            prepared: attemptCtx.prepared,
            traceId: input.traceId,
            parentSpanId: input.parentSpanId,
            spanId: this.generateSpanId(attempt, input.parentSpanId),
            startedAtMs,
            endedAtMs,
            status,
            method: input.method,
            errorType,
            ...(result.clientDisconnected ? {} : { errorClassification }),
            errorMessage: result.error,
            retryCount: result.retryCount,
            contextAttributes: input.contextAttributes,
          }),
        );
        attemptFailures.push(
          attemptFailureSummary({
            attempt,
            status,
            errorType,
            ...(result.clientDisconnected ? {} : { errorClassification }),
            errorMessage: result.error,
          }),
        );
        attemptCtx.outcome = attemptOutcome({
          status,
          errorType,
          ...(result.clientDisconnected ? {} : { errorClassification }),
          errorMessage: result.error,
          networkError: !result.clientDisconnected,
          retryCount: result.retryCount,
          startedAtMs,
          endedAtMs,
          response: failureResponse.clone(),
        });
        attemptCtx.shouldFallback = result.clientDisconnected
          ? false
          : (attemptCtx.shouldFallback ?? shouldFallback);
        await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
        if (attemptCtx.response) {
          return this.resultFromResponse(input, attemptCtx, spans, attemptCtx.response);
        }
        lastFailure = {
          response: failureResponse,
          attempt,
          prepared: attemptCtx.prepared,
        };
        if (!attemptCtx.shouldFallback) break;
        continue;
      }

      if (!result.response.ok) {
        // The error body is read here in full, so the attempt is over: nothing
        // remains for an idle timer to guard.
        result.deadline.settle();
        const bodyRead = await readResponseTextWithLimit(
          result.response,
          this.maxProviderErrorBodyBytes,
        ).catch(() => ({ bodyText: '', truncated: false }));
        const endedAtMs = Math.max(this.now(), responseHeadersAtMs);
        const bodyText = bodyRead.bodyText;
        const errorClassification = classifyProviderError({
          provider: attempt.provider,
          status: result.response.status,
          bodyText,
          headers: result.response.headers,
          nowMs: this.now(),
        });
        const errorType =
          errorClassification?.code ??
          extractProviderErrorType(attempt.provider, result.response.status, bodyText);
        await this.recordCircuitOutcome(attempt, { status: result.response.status });
        this.recordTargetRuntimeOutcome(input, attempt, {
          status: result.response.status,
          errorType,
          errorClassification,
          retryAfterMs: parseRetryAfterMs(result.response.headers, this.now()),
          latencyMs: endedAtMs - startedAtMs,
        });
        attemptFailures.push(
          attemptFailureSummary({
            attempt,
            status: result.response.status,
            errorType,
            errorClassification,
            errorMessage: providerErrorMessage(bodyText),
          }),
        );
        spans.push(
          attemptSpan({
            attempt,
            prepared: attemptCtx.prepared,
            traceId: input.traceId,
            parentSpanId: input.parentSpanId,
            spanId: this.generateSpanId(attempt, input.parentSpanId),
            startedAtMs,
            endedAtMs,
            status: result.response.status,
            method: input.method,
            errorType,
            errorClassification,
            retryCount: result.retryCount,
            contextAttributes: input.contextAttributes,
          }),
        );
        const failureResponse = new Response(bodyText, {
          status: result.response.status,
          statusText: result.response.statusText,
          headers: headersForKnownBody(result.response.headers),
        });
        attemptCtx.outcome = attemptOutcome({
          status: result.response.status,
          errorType,
          errorClassification,
          errorMessage: providerErrorMessage(bodyText),
          retryCount: result.retryCount,
          startedAtMs,
          endedAtMs,
          response: failureResponse.clone(),
        });
        const shouldFallback = shouldFallbackOnStatus(
          attempt.upstream.fallbackPolicy,
          result.response.status,
        );
        attemptCtx.shouldFallback = attemptCtx.shouldFallback ?? shouldFallback;
        await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
        if (attemptCtx.response) {
          return this.resultFromResponse(input, attemptCtx, spans, attemptCtx.response);
        }
        lastFailure = {
          response: failureResponse,
          attempt,
          prepared: attemptCtx.prepared,
        };
        if (!attemptCtx.shouldFallback) break;
        continue;
      }

      const endedAtMs = responseHeadersAtMs;
      spans.push(
        attemptSpan({
          attempt,
          prepared: attemptCtx.prepared,
          traceId: input.traceId,
          parentSpanId: input.parentSpanId,
          spanId: this.generateSpanId(attempt, input.parentSpanId),
          startedAtMs,
          endedAtMs,
          status: result.response.status,
          method: input.method,
          errorType: null,
          retryCount: result.retryCount,
          contextAttributes: input.contextAttributes,
        }),
      );
      await this.recordCircuitOutcome(attempt, { status: result.response.status });
      this.recordTargetRuntimeOutcome(input, attempt, {
        status: result.response.status,
        latencyMs: endedAtMs - startedAtMs,
      });
      const mapped = await adapter.mapResponse(result.response, attempt);
      attemptCtx.outcome = attemptOutcome({
        status: mapped.status,
        errorType: null,
        retryCount: result.retryCount,
        startedAtMs,
        endedAtMs,
      });
      attemptCtx.shouldFallback = false;
      attemptCtx.upstreamResponse = mapped;
      await this.runAttemptPhase(input, attemptCtx, 'after_attempt');
      const response = attemptCtx.response ?? attemptCtx.upstreamResponse;
      return {
        response: this.responseWithStreamHooks(
          input,
          attemptCtx,
          responseBoundToDeadline(response, result.deadline, attemptCtx.state),
        ),
        attempt,
        upstreamUrl: attemptCtx.prepared.url,
        responseShape: attemptCtx.prepared.responseShape,
        attemptSpans: spans,
      };
    }

    if (lastFailure) {
      return {
        response: await gatewayFailureResponse(lastFailure.response, attemptFailures),
        attempt: lastFailure.attempt,
        upstreamUrl: lastFailure.prepared.url,
        responseShape: lastFailure.prepared.responseShape,
        attemptSpans: spans,
      };
    }

    throw new Error('GatewayAttemptExecutor requires at least one attempt');
  }

  private createAttemptContext(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
    prepared: GatewayPreparedRequest,
    attemptState: Map<string, unknown>,
  ): GatewayAttemptPipelineContext {
    return {
      request: input.request,
      path: input.pipelineContext?.path ?? attempt.path,
      requestId: input.requestId,
      startedAtMs: input.pipelineContext?.startedAtMs ?? this.now(),
      requestBodyText: input.requestBodyText,
      attempts: input.attempts,
      state: input.pipelineContext?.state ?? new Map(),
      requestContext: input.pipelineContext?.requestContext,
      // Attempt and stream phases need the project's runtime configuration just
      // as request phases do; a plugin deciding what to do with a response chunk
      // cannot consult settings it cannot see.
      runtimeSnapshot: input.pipelineContext?.runtimeSnapshot,
      runtimeHints: input.pipelineContext?.runtimeHints,
      execution: input.pipelineContext?.execution,
      attempt,
      attemptIndex: attempt.index,
      prepared,
      retryCount: 0,
      attemptState,
    };
  }

  private async runAttemptPhase(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    phase: GatewayAttemptPhase,
  ): Promise<void> {
    if (!GATEWAY_ATTEMPT_PHASES.includes(phase)) return;
    await attemptPhasePipeline(input)?.runPhase(ctx, phase);
  }

  private async resultFromPluginResponse(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    spans: OTelSpan[],
  ): Promise<GatewayAttemptResult | null> {
    if (!ctx.response) return null;
    const endedAtMs = this.now();
    const startedAtMs = ctx.outcome?.startedAtMs ?? endedAtMs;
    const status = ctx.response.status || 200;
    const errorType = status >= 400 ? 'provon.gateway_plugin_response' : null;
    spans.push(
      attemptSpan({
        attempt: ctx.attempt,
        prepared: ctx.prepared,
        traceId: input.traceId,
        parentSpanId: input.parentSpanId,
        spanId: this.generateSpanId(ctx.attempt, input.parentSpanId),
        startedAtMs,
        endedAtMs,
        status,
        method: input.method,
        errorType,
        contextAttributes: input.contextAttributes,
      }),
    );
    ctx.outcome = attemptOutcome({
      status,
      errorType,
      retryCount: 0,
      startedAtMs,
      endedAtMs,
    });
    await this.runAttemptPhase(input, ctx, 'after_attempt');
    return this.resultFromResponse(input, ctx, spans, ctx.response);
  }

  private resultFromResponse(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    spans: OTelSpan[],
    response: Response,
  ): GatewayAttemptResult {
    return {
      response: this.responseWithStreamHooks(input, ctx, response),
      attempt: ctx.attempt,
      upstreamUrl: ctx.prepared.url,
      responseShape: ctx.prepared.responseShape,
      attemptSpans: spans,
    };
  }

  private responseWithStreamHooks(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    response: Response,
  ): Response {
    if (!response.body) return response;
    // fetch already decoded gzip/br bodies; forwarding their framing headers
    // would claim an encoding the caller never receives.
    const forwardedHeaders = headersForForwardedBody(response.headers);
    const headers = forwardedHeaders ?? response.headers;
    const contentType = headers.get('content-type') ?? '';
    const wantsStreamHooks =
      Boolean(input.attemptPlugins?.length) &&
      contentType.includes('text/event-stream') &&
      hasStreamPlugins(input);

    if (!wantsStreamHooks) {
      return forwardedHeaders
        ? new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          })
        : response;
    }

    const stream = this.streamWithHooks(input, ctx, response.body);
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  /**
   * Sends one attempt and returns once response headers arrive.
   *
   * The returned deadline still owns the response: the caller hands it the body
   * so the streaming phase runs under an idle timeout instead of the request
   * deadline. A caller that discards the response instead — a retry, a redirect
   * hop, an error body it reads itself — settles the deadline.
   */
  private async fetchAttempt(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
    prepared: GatewayPreparedRequest,
    attemptCtx: GatewayAttemptPipelineContext,
  ): Promise<{ response: Response; deadline: GatewayAttemptDeadline }> {
    const deadline = new GatewayAttemptDeadline({
      ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
      ...(attempt.upstream.timeoutMs ? { attemptTimeoutMs: attempt.upstream.timeoutMs } : {}),
      streamIdleTimeoutMs: this.streamIdleTimeoutMs,
      clientSignal: input.clientSignal ?? null,
      now: this.now,
    });
    let url = prepared.url;
    let method = input.method.toUpperCase();
    let headers = new Headers(prepared.headers);
    let body = input.bodyAllowed ? (prepared.body ?? prepared.bodyText) : undefined;

    try {
      for (let redirectCount = 0; ; redirectCount += 1) {
        await assertAllowedGatewayOutboundUrl(attempt, url, this.baseUrlPolicy);
        // All preparation, plugin rejection and target checks precede dispatch.
        // Billing commits once here, before any upstream I/O (including retries).
        try {
          await this.runAttemptPhase(input, attemptCtx, 'upstream_dispatch');
        } catch {
          throw new GatewayRequestRejectedError(
            'GATEWAY_DISPATCH_FAILED',
            'Unable to start Gateway request',
            503,
          );
        }
        if (attemptCtx.response) {
          deadline.settle();
          return { response: attemptCtx.response, deadline };
        }
        const response = await this.fetchImpl(url, {
          method,
          headers,
          body,
          signal: deadline.signal,
          redirect: 'manual',
        });
        const location = response.headers.get('location');
        if (!isGatewayRedirectStatus(response.status) || !location) {
          if (!response.ok) {
            // Error bodies must finish within the attempt/request deadline too.
            // Read here so timeout/disconnect uses the same retry/fallback policy
            // as fetch failures, and a slow body cannot stall fallback forever.
            deadline.startErrorBody();
            try {
              const { bodyText } = await readResponseTextWithLimit(
                response,
                this.maxProviderErrorBodyBytes,
                deadline.signal,
              );
              return {
                response: new Response(bodyText, {
                  status: response.status,
                  statusText: response.statusText,
                  headers: headersForKnownBody(response.headers),
                }),
                deadline,
              };
            } finally {
              deadline.settle();
            }
          }
          return { response, deadline };
        }
        if (redirectCount >= MAX_GATEWAY_REDIRECTS) {
          await response.body?.cancel();
          throw new Error(`Gateway upstream exceeded ${MAX_GATEWAY_REDIRECTS} redirects`);
        }

        const nextUrl = new URL(location, url);
        if (nextUrl.origin !== new URL(url).origin) {
          headers = headersWithoutCrossOriginCredentials(headers);
        }
        if (redirectChangesMethodToGet(response.status, method)) {
          method = 'GET';
          body = undefined;
          headers.delete('content-length');
          headers.delete('content-encoding');
          headers.delete('content-type');
        }
        await response.body?.cancel();
        url = nextUrl.toString();
      }
    } catch (error) {
      deadline.settle();
      throw error;
    }
  }

  private async fetchAttemptWithRetries(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
    prepared: GatewayPreparedRequest,
    attemptCtx: GatewayAttemptPipelineContext,
  ): Promise<
    | { response: Response; deadline: GatewayAttemptDeadline; retryCount: number }
    | { error: string; clientDisconnected: boolean; retryCount: number }
  > {
    let retryCount = 0;
    for (;;) {
      try {
        const result = await this.fetchAttempt(input, attempt, prepared, attemptCtx);
        const decision = retryDecisionForStatus({
          policy: attempt.upstream.retryPolicy,
          status: result.response.status,
          headers: result.response.headers,
          attemptNumber: retryCount,
          nowMs: this.now(),
        });
        if (!decision.retry) {
          return { response: result.response, deadline: result.deadline, retryCount };
        }

        result.deadline.settle();
        await result.response.body?.cancel().catch(() => undefined);
        await this.sleep(this.retryDelayWithinDeadline(input, decision.delayMs));
        retryCount += 1;
      } catch (err: unknown) {
        // Dispatch failures must fail closed, not be retried as provider failures.
        if (err instanceof GatewayRequestRejectedError) throw err;
        // A caller that hung up is not served by trying harder, and a request
        // already past its deadline has no budget left to retry within. Both
        // surface as a failed attempt rather than escaping as an exception.
        const clientDisconnected = isClientDisconnect(err);
        const decision = clientDisconnected
          ? { retry: false, delayMs: 0 }
          : retryDecisionForNetworkError({
              policy: attempt.upstream.retryPolicy,
              attemptNumber: retryCount,
            });
        if (!decision.retry || this.remainingDeadlineMs(input) <= 0) {
          return {
            error: err instanceof Error ? err.message : String(err),
            clientDisconnected,
            retryCount,
          };
        }
        await this.sleep(this.retryDelayWithinDeadline(input, decision.delayMs));
        retryCount += 1;
      }
    }
  }

  private retryDelayWithinDeadline(input: GatewayAttemptExecutorInput, delayMs: number): number {
    const remaining = this.remainingDeadlineMs(input);
    return remaining === Number.POSITIVE_INFINITY
      ? delayMs
      : Math.max(0, Math.min(delayMs, remaining));
  }

  private remainingDeadlineMs(input: GatewayAttemptExecutorInput): number {
    if (input.deadlineMs === undefined) return Number.POSITIVE_INFINITY;
    return input.deadlineMs - this.now();
  }

  private async recordCircuitOutcome(
    attempt: GatewayAttempt,
    outcome: { status?: number; networkError?: boolean },
  ): Promise<void> {
    if (!this.circuitBreaker) return;
    const policy = attempt.upstream.circuitBreakerPolicy;
    if (this.circuitBreaker.countsAsFailure(policy, outcome)) {
      await this.circuitBreaker.recordFailure(attempt.circuitKey, policy);
    } else {
      await this.circuitBreaker.recordSuccess(attempt.circuitKey, policy);
    }
  }

  private async shouldAttemptRuntimeTarget(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
  ) {
    const signals = attempt.upstream.routingSignals;
    if (signals?.runtimeState || signals?.availability) {
      const availability =
        signals.availability ?? signals.runtimeState?.availability ?? 'available';
      if (availability === 'available') return null;
      return {
        allowed: false,
        availability,
        reason: signals.runtimeState?.reason ?? null,
      };
    }
    const ref = targetRuntimeRef(input, attempt);
    if (!this.targetStateStore || !ref) return null;
    return this.targetStateStore.shouldAttempt({ ...ref, nowMs: this.now() });
  }

  private async recordTargetRuntimeStart(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
  ): Promise<void> {
    if (this.targetStateWriteMode !== 'full') return;
    const ref = targetRuntimeRef(input, attempt);
    if (!this.targetStateStore || !ref) return;
    await this.targetStateStore.recordAttemptStart({
      ...ref,
      nowMs: this.now(),
    });
  }

  private recordTargetRuntimeOutcome(
    input: GatewayAttemptExecutorInput,
    attempt: GatewayAttempt,
    outcome: {
      status?: number;
      errorType?: string | null;
      errorClassification?: GatewayErrorClassification | null;
      networkError?: boolean;
      retryAfterMs?: number | null;
      latencyMs?: number | null;
      ttftMs?: number | null;
    },
  ): void {
    if (this.targetStateWriteMode === 'none') return;
    const ref = targetRuntimeRef(input, attempt);
    if (!this.targetStateStore || !ref) return;
    this.runBackgroundTask(
      input,
      this.targetStateStore
        .recordAttemptOutcome({
          ...ref,
          ...outcome,
          nowMs: this.now(),
        })
        .then(() => undefined),
      'record target runtime outcome',
    );
  }

  private runBackgroundTask(
    input: GatewayAttemptExecutorInput,
    task: Promise<void>,
    label: string,
  ): void {
    const handled = task.catch((err) => {
      console.error(`[gateway-attempt-executor] failed to ${label}`, err);
    });
    if (!input.runBackgroundTask) {
      void handled;
      return;
    }
    try {
      input.runBackgroundTask(handled);
    } catch {
      void handled;
    }
  }

  private streamWithHooks(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    body: ReadableStream<Uint8Array>,
  ): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    let chunkIndex = 0;
    let started = false;
    let finishing: Promise<void> | undefined;
    const runStreamPhase = this.runStreamPhase.bind(this);
    const finish = (failed: boolean): Promise<void> => {
      if (finishing) return finishing;
      if (failed) ctx.attemptState.set('gateway.stream.failed', true);
      finishing = runStreamPhase(input, ctx, 'stream_end', chunkIndex, new Uint8Array())
        .then(() => undefined)
        .catch((error) => {
          ctx.state.set('gateway.stream.failure_origin', 'platform');
          throw error;
        });
      return finishing;
    };
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        let readingUpstream = false;
        try {
          if (!started) {
            started = true;
            await runStreamPhase(input, ctx, 'stream_start', chunkIndex, new Uint8Array());
          }
          readingUpstream = true;
          const chunk = await reader.read();
          readingUpstream = false;
          if (chunk.done) {
            await finish(false);
            controller.close();
            return;
          }
          const streamCtx = await runStreamPhase(
            input,
            ctx,
            'stream_chunk',
            chunkIndex,
            chunk.value,
          );
          chunkIndex += 1;
          if (streamCtx.terminateStream) {
            await reader
              .cancel(streamCtx.attemptState.get('gateway.stream.abort_reason') ?? 'stream aborted')
              .catch(() => undefined);
            await finish(true);
            controller.close();
            return;
          }
          if (!streamCtx.dropChunk) controller.enqueue(streamCtx.streamChunk);
        } catch (error) {
          // Cancelling an upstream after a hook failure can produce a secondary
          // read error. Never overwrite the platform failure that caused it.
          if (!readingUpstream || ctx.state.get('gateway.stream.failure_origin') !== 'platform')
            ctx.state.set(
              'gateway.stream.failure_origin',
              readingUpstream ? 'upstream' : 'platform',
            );
          await reader.cancel(error).catch(() => undefined);
          await finish(true).catch(() => undefined);
          controller.error(error);
        }
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => undefined);
        await finish(true);
      },
    });
  }

  private async runStreamPhase(
    input: GatewayAttemptExecutorInput,
    ctx: GatewayAttemptPipelineContext,
    phase: GatewayStreamPhase,
    chunkIndex: number,
    chunk: Uint8Array,
  ): Promise<GatewayStreamChunkContext> {
    const streamCtx: GatewayStreamChunkContext = {
      ...ctx,
      chunkIndex,
      rawChunk: chunk,
      streamChunk: chunk,
    };
    if (!input.attemptPlugins?.length) return streamCtx;
    if (!GATEWAY_STREAM_PHASES.includes(phase)) return streamCtx;
    await streamPhasePipeline(input)?.runPhase(streamCtx, phase);
    return streamCtx;
  }
}

function attemptOutcome(
  input: Omit<GatewayAttemptPipelineOutcome, 'latencyMs'>,
): GatewayAttemptPipelineOutcome {
  return {
    ...input,
    latencyMs: Math.max(0, input.endedAtMs - input.startedAtMs),
  };
}

function targetRuntimeRef(
  input: GatewayAttemptExecutorInput,
  attempt: GatewayAttempt,
): GatewayTargetStateEntityRef | null {
  const targetId = attempt.upstream.target?.id ?? attempt.upstream.targetId;
  if (!targetId) return null;
  return {
    organizationId: input.organizationId,
    projectId: input.projectId,
    provider: attempt.upstream.target?.provider ?? attempt.provider,
    targetId,
    credentialId: attempt.upstream.credential?.id ?? null,
    targetUpdatedAt: attempt.upstream.target?.updatedAt ?? null,
    credentialUpdatedAt: attempt.upstream.credential?.updatedAt ?? null,
  };
}
