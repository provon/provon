import { actorApiKeyId, actorUserId } from '@provon/auth/request-context';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import { classifyProviderError } from '@provon/gateway/attempt/error-classification';
import { extractResponseMetadata } from '@provon/gateway/request/metadata';
import {
  gatewayNormalizedTraceTelemetry,
  type GatewayNormalizedTraceTelemetry,
} from '@provon/gateway/telemetry/spans';
import {
  resolveGatewayRequest,
  type GatewayRoutingResolver,
} from '@provon/gateway/routing/resolve';
import {
  extractGatewayContextAttributes,
  resolveGatewayTraceBoundary,
} from '@provon/gateway/request/context';
import { shouldCaptureGatewayTrace } from '@provon/gateway/telemetry/trace-capture';
import {
  GatewayProjectRuntimeResolver,
  GatewayUpstreamResolver,
} from '@provon/gateway/routing/types';
import {
  GatewayRequestSummary,
  GatewayResponseSummary,
  type GatewayTelemetryContribution,
} from '@provon/gateway/telemetry/types';
import { parseGatewayRequest } from '@provon/gateway/request/parse';
import { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { GatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
import { calculateModelCost, resolveProjectModelPrices } from '@provon/model-pricing/service';
import {
  type ModelPrice,
  type ModelPricingStore,
  type UsageCostBreakdown,
} from '@provon/model-pricing/types';
import { createGatewayRequestId } from '@provon/gateway/request/request-ids';
import { GatewayInvokeError } from '../invoke-error.js';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { RequestContext } from '@provon/auth/request-context';
import type { BlobStore } from '@provon/observability/blob-store';
import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import type { TraceStore } from '@provon/observability/trace/store';
import type { GatewayTelemetrySink } from '../telemetry-sink.js';
import type { TelemetrySpanMetering } from '../../bindings/telemetry-metering.js';
import { prepareGatewayTraceSpans } from '../telemetry-writer.js';
import { commitGatewayTelemetryRecords } from '../telemetry-commit.js';

import {
  createModelCreditReservationPlugin,
  type ModelCreditReservationPluginDeps,
} from '../plugins/model-credit-reservation.js';
import { createUsageCapturePlugin } from '@provon/gateway/request/usage-capture';
import { GatewayPipeline, type GatewayPipelineContext } from '@provon/gateway/request/pipeline';
const DEFAULT_PREVIEW_BYTES = 16 * 1024;
const DEFAULT_MAX_RESPONSE_CAPTURE_BYTES = 2 * 1024 * 1024;

/** Shared dependencies for executing a request through the gateway pipeline. */
export interface GatewayInvokeDependencies {
  executor: GatewayAttemptExecutor;
  /** Injected model-credit reservation; internal calls never create Gateway Events. */
  modelCreditReservationDeps?: ModelCreditReservationPluginDeps;
  upstreamResolver: GatewayUpstreamResolver;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  routingResolver?: GatewayRoutingResolver;
  providerRegistry?: GatewayProviderRegistry;
  traceStore?: TraceStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  blobStore?: BlobStore;
  projectActivationStore?: ProjectActivationStore;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  modelPricingStore?: ModelPricingStore;
  runBackgroundTask: (task: Promise<void>) => void;
  now?: () => number;
  generateRequestId?: () => string;
  previewBytes?: number;
  maxResponseCaptureBytes?: number;
}

export interface GatewayInvokeInput {
  requestContext: RequestContext;
  /** OpenAI-compatible request body for the selected Gateway sub-path. */
  body: JsonValue;
  /** Gateway sub-path; defaults to `/chat/completions`. */
  path?: string;
  /** Caller context forwarded into trace boundaries and span attributes. */
  headers?: HeadersInit;
  signal?: AbortSignal;
  /**
   * Trace a model review belongs to. When set, the call joins this trace and
   * returns its spans for the caller to attach instead of storing a standalone
   * trace. Internal model reviews use this so evidence stays with the request
   * that triggered it.
   */
  trace?: {
    traceId: string;
    parentSpanId: string;
    purpose: 'guardrail' | 'memory';
  };
  /**
   * Persist this execution as its own trace. Playground and other preview entry
   * points that are real user actions set this; internal model reviews never do.
   */
  storeTrace?: boolean;
}

export interface GatewayInvokeResult {
  /** Response to forward to the caller (teed; a second copy feeds telemetry). */
  response: Response;
  /** Captured request/trace id (equals the rerun trace id once spans land). */
  requestId: string;
  /**
   * Spans collected for the caller when {@link GatewayInvokeInput.trace} was
   * set; empty otherwise. Resolves after the response body is sampled.
   */
  traceSpans: Promise<readonly OTelSpan[]>;
}

/**
 * Execute an internal request through the Gateway pipeline.
 *
 * This reuses the same upstream resolution, attempt execution, and telemetry
 * capture as the billed gateway, so internal calls route through configured providers
 * (including self-hosted upstreams) and lands as a real, queryable
 * trace. Injected token reservation and settlement apply to the real inference
 * usage independently of trace origin. Internal calls never create a customer
 * Gateway Event or run customer guardrails.
 */
export async function invokeGateway(
  deps: GatewayInvokeDependencies,
  input: GatewayInvokeInput,
): Promise<GatewayInvokeResult> {
  const now = deps.now ?? (() => Date.now());
  const previewBytes = deps.previewBytes ?? DEFAULT_PREVIEW_BYTES;
  const maxResponseCaptureBytes =
    deps.maxResponseCaptureBytes ?? DEFAULT_MAX_RESPONSE_CAPTURE_BYTES;
  const requestId = (deps.generateRequestId ?? (() => createGatewayRequestId()))();
  const path = input.path ?? '/chat/completions';
  const startedAtMs = now();

  const requestBodyText = JSON.stringify(input.body);
  const headers = new Headers(input.headers);
  headers.set('content-type', 'application/json');
  if (input.trace) headers.set('x-otel-trace-id', input.trace.traceId);
  const request = new Request(`https://invoke.local/gateway/v1${path}`, {
    method: 'POST',
    headers,
    body: requestBodyText,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  const runtimeSnapshot =
    (await deps.projectRuntimeResolver?.({
      requestContext: input.requestContext,
      request,
      path,
      runBackgroundTask: deps.runBackgroundTask,
    })) ?? null;
  if (runtimeSnapshot?.enabled === false) {
    throw new GatewayInvokeError('GATEWAY_PAUSED', 'gateway is paused for this project', 503);
  }

  const parsedRequest = parseGatewayRequest({
    bodyText: requestBodyText,
    path,
    requestUrl: request.url,
    providerRegistry: deps.providerRegistry,
    ...(runtimeSnapshot
      ? { knownProviderIds: runtimeSnapshot.targets.map((target) => target.provider) }
      : {}),
  });
  const resolved = await resolveGatewayRequest({
    requestContext: input.requestContext,
    request,
    requestBodyText,
    path,
    upstreamResolver: deps.upstreamResolver,
    ...(deps.routingResolver ? { routingResolver: deps.routingResolver } : {}),
    ...(deps.providerRegistry ? { providerRegistry: deps.providerRegistry } : {}),
    parsedRequest,
    ...(runtimeSnapshot ? { runtimeSnapshot } : {}),
  });
  if (resolved.attempts.length === 0) {
    throw new GatewayInvokeError(
      'UPSTREAM_NOT_CONFIGURED',
      'no upstream configured for any provider matching the requested model',
      404,
    );
  }

  const requestMetadata = parsedRequest.metadata;
  let pricingLoad: Promise<readonly ModelPrice[] | undefined> | undefined;
  const loadPricingModels = () => (pricingLoad ??= gatewayPricingModels(deps, input));
  const traceBoundary = resolveGatewayTraceBoundary(request.headers, requestId);
  const contextAttributes = extractGatewayContextAttributes(request.headers);
  const reservationPlugin = deps.modelCreditReservationDeps
    ? createModelCreditReservationPlugin({
        ...deps.modelCreditReservationDeps,
        holdGatewayEvents: false,
      })
    : undefined;
  const pipelineContext: GatewayPipelineContext = {
    request,
    path,
    requestId,
    startedAtMs,
    requestBodyText,
    parsedRequest,
    ...(runtimeSnapshot ? { runtimeSnapshot } : {}),
    attempts: resolved.attempts,
    state: new Map(),
    requestContext: input.requestContext,
  };
  const reservationPipeline = reservationPlugin
    ? new GatewayPipeline({ plugins: [reservationPlugin] })
    : undefined;
  let execution: Awaited<ReturnType<GatewayAttemptExecutor['execute']>>;
  try {
    execution = await deps.executor.execute({
      attempts: resolved.attempts,
      request,
      requestBodyText,
      method: 'POST',
      bodyAllowed: true,
      requestId,
      organizationId: input.requestContext.organizationId,
      projectId: input.requestContext.projectId,
      traceId: traceBoundary.traceId,
      parentSpanId: requestId,
      contextAttributes,
      parsedRequest,
      loadPricingModels,
      pipelineContext,
      ...(reservationPlugin
        ? { attemptPlugins: [createUsageCapturePlugin(), reservationPlugin] }
        : {}),
      ...(input.signal ? { clientSignal: input.signal } : {}),
      runBackgroundTask: deps.runBackgroundTask,
    });
    pipelineContext.execution = execution;
    pipelineContext.response = execution.response;
    pipelineContext.completion = 'completed';
  } finally {
    // The reservation owns normal completion, admission denial, and failures.
    // Streaming usage is settled by the executor's stream_end hook; unknown
    // usage stays pending rather than being estimated or fabricated as zero.
    await reservationPipeline?.runPhase(pipelineContext, 'settle');
    await reservationPipeline?.runPhase(pipelineContext, 'request_complete');
  }

  const requestSummary: GatewayRequestSummary = {
    id: requestId,
    traceId: traceBoundary.traceId,
    traceRootSpanId: traceBoundary.rootSpanId,
    project: input.requestContext.projectId,
    actorType: input.requestContext.actor.type,
    actorUserId: actorUserId(input.requestContext.actor),
    actorApiKeyId: actorApiKeyId(input.requestContext.actor),
    provider: 'unified',
    upstreamProvider: execution.attempt.provider,
    upstreamAuthType: execution.attempt.authType,
    method: 'POST',
    path,
    upstreamUrl: execution.upstreamUrl,
    requestModel: execution.attempt.upstreamModel ?? requestMetadata.requestModel ?? null,
    stream: requestMetadata.stream,
    bodySizeBytes: utf8Size(requestBodyText),
    bodyPreview: previewText(requestBodyText, previewBytes),
    bodyAttachment:
      !input.trace && (deps.gatewayTelemetrySink || deps.traceStore) && requestBodyText.length > 0
        ? {
            contentType: 'application/json',
            content: requestBodyText,
            source: 'request_body',
          }
        : null,
    contextAttributes,
    genAI: requestMetadata.requestGenAI,
    decisionActions: [],
  };

  let resolveTraceSpans!: (spans: readonly OTelSpan[]) => void;
  const traceSpans = new Promise<readonly OTelSpan[]>((resolve) => {
    resolveTraceSpans = resolve;
  });
  const responseForClient = responseWithGatewayTelemetrySampling({
    response: execution.response,
    requestId,
    maxBytes: maxResponseCaptureBytes,
    now,
    runBackgroundTask: deps.runBackgroundTask,
    onFinished: async (bodyRead) => {
      try {
        if (input.trace) {
          const spans = await collectGatewayTraceSpans({
            requestSummary,
            response: execution.response,
            responseShape: execution.responseShape,
            attemptSpans: execution.attemptSpans,
            startedAtMs,
            previewBytes,
            bodyRead,
            loadPricingModels,
          });
          resolveTraceSpans(reparentCollectedReviewSpans(spans, input.trace, requestId));
          return;
        }
        if (input.storeTrace) {
          await writeGatewayTelemetry({
            origin: 'internal',
            traceStore: deps.traceStore,
            gatewayTelemetrySink: deps.gatewayTelemetrySink,
            traceSummaryMaterializationQueue: deps.traceSummaryMaterializationQueue,
            projectActivationStore: deps.projectActivationStore,
            blobStore: deps.blobStore,
            organizationId: input.requestContext.organizationId,
            requestSummary,
            response: responseWithoutBody(execution.response),
            bodyRead,
            responseShape: execution.responseShape,
            attemptSpans: execution.attemptSpans,
            startedAtMs,
            now,
            previewBytes,
            maxResponseCaptureBytes,
            loadPricingModels,
            // Preview runs are explicit user actions; keep their trace independent
            // of the background request-capture filter.
            traceCapture: { mode: 'all' },
          });
        }
        // Internal review calls without a source trace are not user traffic and
        // never persist a standalone trace.
        resolveTraceSpans([]);
      } catch (error) {
        // Span collection/persistence is evidence, never the decision. A failure
        // here must resolve (not leave traceSpans pending) so callers awaiting
        // the spans still receive the model conclusion; the default background
        // runner would otherwise only log the rejection and hang the await.
        console.error('[gateway-invoke] trace span collection failed', error);
        resolveTraceSpans([]);
      }
    },
  });

  return {
    response: responseForClient,
    requestId,
    traceSpans,
  };
}

/**
 * Builds the spans for an internal review call without persisting them. The
 * caller attaches them to the request trace that triggered the review.
 */
async function collectGatewayTraceSpans(input: {
  requestSummary: GatewayRequestSummary;
  response: Response;
  responseShape: string;
  attemptSpans: OTelSpan[];
  startedAtMs: number;
  previewBytes: number;
  bodyRead: GatewayResponseBodyRead;
  loadPricingModels: () => Promise<readonly ModelPrice[] | undefined>;
}): Promise<OTelSpan[]> {
  const responseSummaryBase = buildGatewayResponseSummary({
    response: input.response,
    bodyRead: input.bodyRead,
    requestSummary: input.requestSummary,
    responseShape: input.responseShape,
    startedAtMs: input.startedAtMs,
    previewBytes: input.previewBytes,
  });
  const pricingModels = await input.loadPricingModels();
  const cost = gatewayCost({
    requestSummary: input.requestSummary,
    responseSummary: responseSummaryBase,
    pricingModels,
  });
  return prepareGatewayTraceSpans({
    telemetry: {
      request: input.requestSummary,
      // Review prompts and outputs are not copied into the source trace; the
      // spans keep model, tokens, latency and cost.
      response: { ...responseSummaryBase, bodyAttachment: null },
      startedAtMs: input.startedAtMs,
      endedAtMs: input.bodyRead.endedAtMs,
      cost,
    },
    attemptSpans: input.attemptSpans,
  });
}

/**
 * Re-parents a collected review trace under the request that triggered it.
 * The synthesized per-request root is dropped: the source trace already has a
 * root, and the review SERVER span becomes a child of the source request span.
 */
function reparentCollectedReviewSpans(
  spans: readonly OTelSpan[],
  trace: NonNullable<GatewayInvokeInput['trace']>,
  requestId: string,
): OTelSpan[] {
  return spans
    .filter((span) => span.attributes['provon.trace.root'] !== true)
    .map((span) => ({
      ...span,
      parent_span_id: span.span_id === requestId ? trace.parentSpanId : span.parent_span_id,
      attributes: {
        ...span.attributes,
        'provon.internal.model_review': trace.purpose,
      },
    }));
}

async function gatewayPricingModels(
  deps: GatewayInvokeDependencies,
  input: GatewayInvokeInput,
): Promise<readonly ModelPrice[] | undefined> {
  const projectModels = deps.modelPricingStore
    ? await deps.modelPricingStore.list({
        organizationId: input.requestContext.organizationId,
        projectId: input.requestContext.projectId,
      })
    : [];
  return projectModels.length > 0 ? resolveProjectModelPrices(projectModels) : undefined;
}

// --- Shared telemetry capture kernel (also used by the billed gateway route) ---

export interface GatewayResponseBodyRead {
  bodyText: string;
  firstChunkAtMs: number | null;
  endedAtMs: number;
  sizeBytes: number;
  truncated: boolean;
}

export function responseWithGatewayTelemetrySampling(input: {
  response: Response;
  requestId: string;
  maxBytes: number;
  now: () => number;
  runBackgroundTask: (task: Promise<void>) => void;
  onFinished: (bodyRead: GatewayResponseBodyRead) => Promise<void>;
  /**
   * Optional transform applied only to the client-bound branch (e.g. redaction
   * unmasking). The sampler always observes the original response bytes, so
   * stored traces never see values restored for the caller.
   */
  clientChunkTransform?: (chunk: Uint8Array) => Uint8Array;
  /** Final client-only fragment (e.g. a carried token suffix) at stream end. */
  clientChunkFlush?: () => Uint8Array | null;
}): Response {
  const body = input.response.body;
  if (!body) {
    input.runBackgroundTask(
      input.onFinished({
        bodyText: '',
        firstChunkAtMs: null,
        endedAtMs: input.now(),
        sizeBytes: 0,
        truncated: false,
      }),
    );
    return new Response(null, {
      status: input.response.status,
      statusText: input.response.statusText,
      headers: responseHeadersForClient(input.response.headers, input.requestId),
    });
  }

  const sampler = new GatewayResponseSampler(input.maxBytes, input.now);
  const clientChunkTransform = input.clientChunkTransform;
  const clientChunkFlush = input.clientChunkFlush;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      // Sampling happens on the untouched bytes; only the client copy is transformed.
      sampler.append(chunk);
      controller.enqueue(clientChunkTransform ? clientChunkTransform(chunk) : chunk);
    },
    flush(controller) {
      const tail = clientChunkFlush?.();
      if (tail && tail.byteLength > 0) controller.enqueue(tail);
    },
  });
  input.runBackgroundTask(
    body
      .pipeTo(stream.writable)
      .catch(() => undefined)
      .then(() => input.onFinished(sampler.finish())),
  );
  return new Response(stream.readable, {
    status: input.response.status,
    statusText: input.response.statusText,
    headers: responseHeadersForClient(input.response.headers, input.requestId),
  });
}

class GatewayResponseSampler {
  private readonly chunks: Uint8Array[] = [];
  private capturedBytes = 0;
  private totalBytes = 0;
  private truncated = false;
  private firstChunkAtMs: number | null = null;

  constructor(
    private readonly maxBytes: number,
    private readonly now: () => number,
  ) {}

  append(chunk: Uint8Array): void {
    if (this.firstChunkAtMs === null) this.firstChunkAtMs = this.now();
    this.totalBytes += chunk.byteLength;
    const remaining = this.maxBytes - this.capturedBytes;
    if (remaining <= 0) {
      this.truncated = true;
      return;
    }
    const captured = chunk.byteLength > remaining ? chunk.slice(0, remaining) : chunk;
    this.chunks.push(captured);
    this.capturedBytes += captured.byteLength;
    if (captured.byteLength < chunk.byteLength) this.truncated = true;
  }

  finish(): GatewayResponseBodyRead {
    const bytes = new Uint8Array(this.capturedBytes);
    let offset = 0;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      bodyText: new TextDecoder().decode(bytes),
      firstChunkAtMs: this.firstChunkAtMs,
      endedAtMs: this.now(),
      sizeBytes: this.totalBytes,
      truncated: this.truncated,
    };
  }
}

export function responseWithoutBody(response: Response): Response {
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function readGatewayResponseBody(
  response: Response,
  now: () => number,
  maxBytes: number,
): Promise<GatewayResponseBodyRead> {
  if (!response.body) {
    return { bodyText: '', firstChunkAtMs: null, endedAtMs: now(), sizeBytes: 0, truncated: false };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let firstChunkAtMs: number | null = null;
  let sizeBytes = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstChunkAtMs === null) firstChunkAtMs = now();
    if (sizeBytes + value.byteLength > maxBytes) {
      const remaining = Math.max(0, maxBytes - sizeBytes);
      if (remaining > 0) {
        chunks.push(decoder.decode(value.slice(0, remaining), { stream: true }));
        sizeBytes += remaining;
      }
      truncated = true;
      await reader.cancel();
      break;
    }
    sizeBytes += value.byteLength;
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());

  return {
    bodyText: chunks.join(''),
    firstChunkAtMs,
    endedAtMs: now(),
    sizeBytes,
    truncated,
  };
}

function buildGatewayResponseSummary(input: {
  response: Response;
  bodyRead: GatewayResponseBodyRead;
  requestSummary: GatewayRequestSummary;
  responseShape: string;
  startedAtMs: number;
  previewBytes: number;
}): GatewayResponseSummary {
  const { bodyRead, requestSummary } = input;
  const responseMetadata = extractResponseMetadata(
    input.responseShape,
    bodyRead.bodyText,
    requestSummary.requestModel,
  );
  const errorClassification = classifyProviderError({
    provider: requestSummary.upstreamProvider,
    status: input.response.status,
    bodyText: bodyRead.bodyText,
    headers: input.response.headers,
    nowMs: bodyRead.endedAtMs,
  });
  return {
    status: input.response.status,
    responseModel: responseMetadata.responseModel ?? requestSummary.requestModel ?? null,
    responseId: responseMetadata.responseId ?? null,
    finishReasons: responseMetadata.finishReasons ?? null,
    usage: responseMetadata.usage,
    bodySizeBytes: responseBodySize(input.response.headers, bodyRead),
    bodyPreview: previewText(bodyRead.bodyText, input.previewBytes),
    bodyAttachment: null,
    ttftMs:
      requestSummary.stream && bodyRead.firstChunkAtMs !== null
        ? bodyRead.firstChunkAtMs - input.startedAtMs
        : null,
    durationMs: bodyRead.endedAtMs - input.startedAtMs,
    errorType: errorClassification?.code ?? null,
    errorClassification,
    genAI: responseMetadata.responseGenAI,
  };
}

export function actualGatewayTokens(responseSummary: GatewayResponseSummary): number {
  const usage = responseSummary.usage;
  if (!usage) return 0;
  return Math.max(
    0,
    (usage.inputTokens ?? 0) +
      (usage.outputTokens ?? 0) +
      (usage.reasoningOutputTokens ?? 0) +
      (usage.cacheCreationInputTokens ?? 0) +
      (usage.cacheReadInputTokens ?? 0),
  );
}

export function actualGatewayCostUsd(input: {
  requestSummary: GatewayRequestSummary;
  responseSummary: GatewayResponseSummary;
  pricingModels?: readonly ModelPrice[];
}): number {
  return Math.max(0, gatewayCost(input).total_cost_usd ?? 0);
}

function gatewayCost(input: {
  requestSummary: GatewayRequestSummary;
  responseSummary: GatewayResponseSummary;
  pricingModels?: readonly ModelPrice[];
}): UsageCostBreakdown {
  return calculateModelCost(
    {
      providerId: input.requestSummary.upstreamProvider,
      requestModel: input.requestSummary.requestModel ?? null,
      responseModel: input.responseSummary.responseModel ?? null,
      usage: {
        input_tokens: input.responseSummary.usage?.inputTokens ?? null,
        output_tokens: input.responseSummary.usage?.outputTokens ?? null,
        reasoning_output_tokens: input.responseSummary.usage?.reasoningOutputTokens ?? null,
        cache_creation_input_tokens: input.responseSummary.usage?.cacheCreationInputTokens ?? null,
        cache_read_input_tokens: input.responseSummary.usage?.cacheReadInputTokens ?? null,
      },
    },
    { models: input.pricingModels },
  );
}

/**
 * Store the captured response body and write gateway trace spans. Shared by the
 * check invoker and the billed gateway route. Settlement of managed-model usage is
 * the caller's responsibility (the billed route does it; checks skip it).
 */
export async function writeGatewayTelemetry(input: {
  origin: 'gateway' | 'internal';
  telemetryMetering?: TelemetrySpanMetering;
  traceStore?: TraceStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  projectActivationStore?: ProjectActivationStore;
  blobStore?: BlobStore;
  organizationId: string;
  requestSummary: GatewayRequestSummary;
  /**
   * In-memory capability projection factory. Materialized into
   * `requestSummary.telemetryContribution` after response summaries settle and
   * before the telemetry envelope is handed to a (possibly serializing) sink.
   */
  contributeTelemetry?: (endedAtMs: number) => GatewayTelemetryContribution;
  response: Response;
  responseShape: string;
  attemptSpans: OTelSpan[];
  /** Already-normalized spans to append to this request's trace (model reviews). */
  extraSpans?: readonly OTelSpan[];
  startedAtMs: number;
  now: () => number;
  previewBytes: number;
  maxResponseCaptureBytes: number;
  bodyRead?: GatewayResponseBodyRead;
  pricingModels?: readonly ModelPrice[];
  loadPricingModels?: () => Promise<readonly ModelPrice[] | undefined>;
  traceCapture?: GatewayTraceCaptureConfig;
  /** Optional hook to settle managed-model usage once the response summary is known. */
  onResponseSummary?: (summary: GatewayResponseSummary) => Promise<void>;
  /** Optional sidecar hook for the normalized telemetry envelope. */
  onNormalizedTraceTelemetry?: (telemetry: GatewayNormalizedTraceTelemetry) => Promise<void> | void;
}): Promise<void> {
  const bodyRead =
    input.bodyRead ??
    (await readGatewayResponseBody(input.response, input.now, input.maxResponseCaptureBytes).catch(
      () => ({
        bodyText: '',
        firstChunkAtMs: null,
        endedAtMs: input.now(),
        sizeBytes: 0,
        truncated: false,
      }),
    ));
  const responseSummaryBase = buildGatewayResponseSummary({
    response: input.response,
    bodyRead,
    requestSummary: input.requestSummary,
    responseShape: input.responseShape,
    startedAtMs: input.startedAtMs,
    previewBytes: input.previewBytes,
  });

  if (input.onResponseSummary) {
    await input.onResponseSummary(responseSummaryBase);
  }

  if (!input.gatewayTelemetrySink && !input.traceStore) return;
  const pricingModels = input.pricingModels ?? (await input.loadPricingModels?.());
  const cost = gatewayCost({
    requestSummary: input.requestSummary,
    responseSummary: responseSummaryBase,
    pricingModels,
  });
  const actualCostUsd = Math.max(0, cost.total_cost_usd ?? 0);
  const actualTokens = actualGatewayTokens(responseSummaryBase);
  const captureTrace = shouldCaptureGatewayTrace({
    traceCapture: input.traceCapture,
    request: input.requestSummary,
    response: responseSummaryBase,
    attemptSpans: input.attemptSpans,
    actualCostUsd,
    actualTokens,
  });
  if (!captureTrace) return;

  // Background audits have settled by now (via onResponseSummary) and the final
  // end timestamp is known. Materialize the capability projection into plain
  // serializable data on the request copy that enters the envelope, so a
  // JSON-persisting sink (Node libSQL queue) preserves it for the span worker.
  const telemetryContribution = input.contributeTelemetry?.(bodyRead.endedAtMs);
  const telemetryRequest: GatewayRequestSummary = telemetryContribution
    ? { ...input.requestSummary, telemetryContribution }
    : input.requestSummary;

  const responseSummary: GatewayResponseSummary = {
    ...responseSummaryBase,
    bodyAttachment:
      !bodyRead.truncated && bodyRead.bodyText.length > 0
        ? {
            contentType: input.response.headers.get('content-type') ?? 'application/json',
            content: bodyRead.bodyText,
            source: 'response_body',
          }
        : null,
  };

  const telemetry = {
    request: telemetryRequest,
    response: responseSummary,
    startedAtMs: input.startedAtMs,
    endedAtMs: bodyRead.endedAtMs,
    cost,
  };
  if (input.gatewayTelemetrySink) {
    await input.gatewayTelemetrySink.write({
      origin: input.origin,
      organizationId: input.organizationId,
      telemetry,
      attemptSpans: input.attemptSpans,
      ...(input.extraSpans && input.extraSpans.length > 0 ? { extraSpans: input.extraSpans } : {}),
    });
    return;
  }

  const traceStore = input.traceStore;
  if (!traceStore) return;
  const requestSpans = await prepareGatewayTraceSpans({
    telemetry,
    attemptSpans: input.attemptSpans,
    ...(input.blobStore ? { blobStore: input.blobStore } : {}),
  });
  const spans =
    input.extraSpans && input.extraSpans.length > 0
      ? [...requestSpans, ...input.extraSpans]
      : requestSpans;
  const normalizedTraceTelemetry = gatewayNormalizedTraceTelemetry({
    projectId: input.requestSummary.project,
    requestId: input.requestSummary.id,
    spans,
  });
  await input.onNormalizedTraceTelemetry?.(normalizedTraceTelemetry);
  await commitGatewayTelemetryRecords({
    origin: input.origin,
    organizationId: input.organizationId,
    projectId: input.requestSummary.project,
    traceId: input.requestSummary.traceId,
    startedAtMs: input.startedAtMs,
    activatedAtMs: bodyRead.endedAtMs,
    preparedSpans: normalizedTraceTelemetry.spans.map(prepareNormalizedTelemetrySpanForWrite),
    meteredSpans: normalizedTraceTelemetry.spans,
    traceStore,
    telemetryMetering: input.telemetryMetering,
    projectActivationStore: input.projectActivationStore,
    traceSummaryMaterializationQueue: input.traceSummaryMaterializationQueue,
  });
}

function responseHeadersForClient(headers: Headers, requestId: string): Headers {
  const next = new Headers(headers);
  next.set('x-provon-request-id', requestId);
  next.delete('content-length');
  return next;
}

function responseBodySize(
  headers: Headers,
  bodyRead: { sizeBytes: number; truncated: boolean },
): number {
  const contentLength = parseContentLength(headers);
  return contentLength ?? bodyRead.sizeBytes;
}

function parseContentLength(headers: Headers): number | null {
  const value = headers.get('content-length');
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function previewText(input: string, maxBytes: number): string | null {
  if (!input) return null;
  const encoded = new TextEncoder().encode(input);
  if (encoded.byteLength <= maxBytes) return input;
  return new TextDecoder().decode(encoded.slice(0, maxBytes));
}

function utf8Size(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
