import type { BlobStore } from '@provon/observability/blob-store';
import type { GatewayPlugin, GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  decideGatewayTraceCaptureBeforeResponseBody,
  gatewayTraceCaptureIncludesModelReviews,
  type GatewayTraceCapturePreBodyDecision,
} from '@provon/gateway/telemetry/trace-capture';
import type { GatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
import type { GatewayAttemptResult } from '@provon/gateway/attempt/types';
import type {
  GatewayRequestSummary,
  GatewayResponseSummary,
  GatewayTelemetryContribution,
} from '@provon/gateway/telemetry/types';
import type { GatewayUsage } from '@provon/gateway/usage/types';
import type {
  GatewayUsageLimitStore,
  GatewayUsageMetric,
  GatewayUsageReservation,
} from '@provon/gateway/usage/limits';
import type { GatewayNormalizedTraceTelemetry } from '@provon/gateway/telemetry/spans';
import type { ModelPrice } from '@provon/model-pricing/types';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { TraceStore } from '@provon/observability/trace/store';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import type { GatewayTelemetrySink } from '../telemetry-sink.js';
import { settleOrCancelGatewayUsageReservations } from '../runtime/admission.js';
import {
  actualGatewayCostUsd,
  actualGatewayTokens,
  responseWithGatewayTelemetrySampling as sampleGatewayTelemetryResponse,
  responseWithoutBody,
  writeGatewayTelemetry,
  type GatewayResponseBodyRead as InvokerGatewayResponseBodyRead,
} from '../runtime/invoker.js';
import { isGatewayEventStreamResponse, parseContentLength } from './http-body.js';
import { GATEWAY_PLUGIN_STATE, stateValue } from './state.js';
import {
  GUARDRAIL_STATE,
  ensureModelReviewSpans,
  guardrailDecisionsOf,
} from './guardrails/state.js';
import { clientUnmaskTransform } from './guardrails/unmask.js';
import { responseWithClientUnmask } from '@provon/gateway/request/client-unmask';
import { guardrailModificationHeaders } from './guardrails/modification-headers.js';
import type { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';

export interface GatewayResponseTelemetryState {
  organizationId: string;
  traceCapture?: GatewayTraceCaptureConfig;
  requestSummary: GatewayRequestSummary;
  responseShape: string;
  attemptSpans: OTelSpan[];
  modelCreditReservation?: GatewayAttemptResult['modelCreditReservation'];
  usageReservations: GatewayUsageReservation[];
  pricingModels?: readonly ModelPrice[];
  loadPricingModels: () => Promise<readonly ModelPrice[] | undefined>;
  /**
   * In-memory capability projection factory. Invoked once at telemetry
   * finalization (after background audits settle, with the final end time) and
   * materialized into the serializable summary before any sink persists it.
   */
  contributeTelemetry?: (endedAtMs: number) => GatewayTelemetryContribution;
}

interface GatewayResponseBodyRead {
  bodyText: string;
  firstChunkAtMs: number | null;
  endedAtMs: number;
  sizeBytes: number;
  truncated: boolean;
  skipped: boolean;
}

export function createGatewayTelemetryPlugin(input: GatewayServiceRequestInput): GatewayPlugin {
  return {
    id: 'provon.settlement-telemetry',
    category: 'observability',
    version: 1,
    priority: 1000,
    phases: {
      settle: (ctx) => {
        const telemetry = stateValue<GatewayResponseTelemetryState>(
          ctx,
          GATEWAY_PLUGIN_STATE.responseTelemetry,
        );
        if (!telemetry || !ctx.response) return;
        // Surface delivered-body rewrites (redaction, transform truncation) as a
        // machine-readable signal before any delivery wrapper clones the headers.
        const modificationHeaders = guardrailModificationHeaders({
          decisions: guardrailDecisionsOf(ctx),
          vault: stateValue<RedactionTokens | undefined>(ctx, GUARDRAIL_STATE.redactionVault),
        });
        if (modificationHeaders) {
          ctx.response = responseWithGuardrailHeaders(ctx.response!, modificationHeaders);
          if (!ctx.response) return;
        }
        // Unmasking is a delivery concern independent of telemetry: even when
        // no trace is written, the caller still receives restored values.
        const unmask = clientUnmaskTransform(input, ctx);
        const traceCaptureDecision = gatewayTraceCaptureDecisionBeforeBody(
          input,
          telemetry,
          ctx.response,
        );
        // Ensure the list is the one stored in state: late (streaming/
        // background) review appends mutate this same reference after settle.
        const modelReviewSpans = gatewayTraceCaptureIncludesModelReviews(telemetry.traceCapture)
          ? ensureModelReviewSpans(ctx)
          : [];
        const needsSettlement = needsGatewayTelemetrySettlement(telemetry);
        if (traceCaptureDecision === 'skip' && !needsSettlement) {
          if (unmask) {
            ctx.response = responseWithClientUnmask(ctx.response, unmask);
          }
          return;
        }
        const captureResponseBody = shouldCaptureGatewayTelemetryResponseBody(
          ctx.response,
          telemetry,
          traceCaptureDecision,
          needsSettlement,
          input.maxResponseCaptureBytes,
        );
        const captureStreamTelemetry = shouldCaptureGatewayTelemetryStream(
          ctx.response,
          telemetry,
          traceCaptureDecision,
          needsSettlement,
        );
        // When an output guardrail blocked after the upstream already served the
        // response, settlement must charge the stashed upstream usage instead of
        // parsing the 409 body the client received.
        const usageOverride = stashedGuardrailBlockUsage(ctx);
        const observations = stateValue<Promise<void>[]>(ctx, GUARDRAIL_STATE.observations) ?? [];
        const waitObservations = async () => {
          for (let index = 0; index < observations.length; index++) {
            await Promise.allSettled([observations[index]!]);
          }
          // Background audit observations may append decisions after the summary
          // was built; refresh the action vocabulary. The contribution factory
          // reads the live decision/check state at finalization.
          requestSummary.decisionActions = guardrailDecisionsOf(ctx).map(
            (decision) => decision.action,
          );
          requestSummary.decisionRuleIds = guardrailDecisionsOf(ctx).map(
            (decision) => decision.pluginId,
          );
        };
        const requestSummary: GatewayRequestSummary = {
          ...telemetry.requestSummary,
          decisionActions: guardrailDecisionsOf(ctx).map((decision) => decision.action),
          decisionRuleIds: guardrailDecisionsOf(ctx).map((decision) => decision.pluginId),
        };
        telemetry.requestSummary = requestSummary;
        // Client-only unmasking: the sampler below still stores redacted bytes,
        // so original values never enter the trace while the caller sees them.
        if (captureResponseBody || captureStreamTelemetry) {
          ctx.response = responseWithGatewayTelemetrySampling({
            routeInput: input,
            response: ctx.response,
            requestSummary,
            telemetry,
            usageOverride,
            waitObservations,
            extraSpans: modelReviewSpans,
            startedAtMs: ctx.startedAtMs,
            ...(unmask
              ? {
                  clientChunkTransform: unmask.transform,
                  clientChunkFlush: unmask.flush,
                }
              : {}),
          });
          return;
        }
        // No body is captured for telemetry, so unmask directly on the client
        // response; the background trace task receives a body-less response.
        if (unmask) {
          ctx.response = responseWithClientUnmask(ctx.response, unmask);
        }
        input.runBackgroundTask(
          captureGatewayTelemetry({
            traceStore: input.opts.traceStore,
            gatewayTelemetrySink: input.opts.gatewayTelemetrySink,
            telemetryMetering: input.opts.telemetryMetering,
            traceSummaryMaterializationQueue: input.opts.traceSummaryMaterializationQueue,
            projectActivationStore: input.opts.projectActivationStore,
            blobStore: input.opts.blobStore,
            organizationId: telemetry.organizationId,
            traceCapture: telemetry.traceCapture,
            extraSpans: modelReviewSpans,
            requestSummary,
            contributeTelemetry: telemetry.contributeTelemetry,
            response: responseWithoutBody(ctx.response),
            responseShape: telemetry.responseShape,
            attemptSpans: telemetry.attemptSpans,
            modelCreditReservation: telemetry.modelCreditReservation,
            usageReservations: telemetry.usageReservations,
            pricingModels: telemetry.pricingModels,
            loadPricingModels: telemetry.loadPricingModels,
            usageLimitStore: input.opts.usageLimitStore,
            startedAtMs: ctx.startedAtMs,
            now: input.now,
            previewBytes: input.previewBytes,
            maxResponseCaptureBytes: input.maxResponseCaptureBytes,
            captureResponseBody,
            waitObservations,
            ...(usageOverride ? { usageOverride } : {}),
          }),
        );
      },
    },
  };
}

function stashedGuardrailBlockUsage(ctx: GatewayPipelineContext): GatewayUsage | undefined {
  // Only numbers are stashed at the original response stage; settlement never
  // parses the client (possibly block) body.
  return stateValue<GatewayUsage | null>(ctx, GUARDRAIL_STATE.blockUsage) ?? undefined;
}

/**
 * Clones a response with additional headers while preserving the body stream
 * and every existing header (notably content-type and request id).
 */
function responseWithGuardrailHeaders(
  response: Response,
  headers: Record<string, string>,
): Response {
  const next = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) next.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: next,
  });
}

function gatewayTraceCaptureDecisionBeforeBody(
  input: GatewayServiceRequestInput,
  telemetry: GatewayResponseTelemetryState,
  response: Response,
): GatewayTraceCapturePreBodyDecision {
  if (!hasGatewayTelemetryWriter(input.opts)) return 'skip';
  return decideGatewayTraceCaptureBeforeResponseBody({
    traceCapture: telemetry.traceCapture,
    request: telemetry.requestSummary,
    response: responseSummaryBeforeBody(response),
    attemptSpans: telemetry.attemptSpans,
    actualCostUsd: 0,
    actualTokens: 0,
  });
}

function needsGatewayTelemetrySettlement(telemetry: GatewayResponseTelemetryState): boolean {
  if (telemetry.usageReservations.length > 0) return true;
  if (telemetry.modelCreditReservation) return true;
  return false;
}

export function hasGatewayTelemetryWriter(
  opts: Pick<GatewayServiceRequestInput['opts'], 'gatewayTelemetrySink' | 'traceStore'>,
): boolean {
  return Boolean(opts.gatewayTelemetrySink || opts.traceStore);
}

function shouldCaptureGatewayTelemetryResponseBody(
  response: Response,
  telemetry: GatewayResponseTelemetryState,
  traceCaptureDecision: GatewayTraceCapturePreBodyDecision,
  needsSettlement: boolean,
  maxResponseCaptureBytes: number,
): boolean {
  if (!needsSettlement && traceCaptureDecision === 'skip') return false;
  if (telemetry.requestSummary.stream) return false;
  const contentLength = parseContentLength(response.headers);
  if (contentLength !== null && contentLength > maxResponseCaptureBytes) return false;
  return Boolean(response.body) && !isGatewayEventStreamResponse(response.headers);
}

function shouldCaptureGatewayTelemetryStream(
  response: Response,
  telemetry: GatewayResponseTelemetryState,
  traceCaptureDecision: GatewayTraceCapturePreBodyDecision,
  needsSettlement: boolean,
): boolean {
  if (!needsSettlement && traceCaptureDecision === 'skip') return false;
  return (
    Boolean(response.body) &&
    (telemetry.requestSummary.stream || isGatewayEventStreamResponse(response.headers))
  );
}

function responseSummaryBeforeBody(response: Response): GatewayResponseSummary {
  return {
    status: response.status,
    responseModel: null,
    responseId: null,
    finishReasons: null,
    usage: undefined,
    bodySizeBytes: parseContentLength(response.headers) ?? 0,
    bodyPreview: null,
    bodyAttachment: null,
    ttftMs: null,
    durationMs: 0,
    errorType: null,
    errorClassification: null,
    genAI: undefined,
  };
}

function usageSettlementActuals(input: {
  actualCostUsd: number | null;
  actualTokens: number | null;
}): Partial<Record<GatewayUsageMetric, number>> {
  return {
    requests: 1,
    ...(input.actualTokens !== null ? { tokens: input.actualTokens } : {}),
    ...(input.actualCostUsd !== null ? { cost_usd: input.actualCostUsd } : {}),
  };
}

async function captureGatewayTelemetry(input: GatewayTelemetryCaptureInput): Promise<void> {
  const bodyRead: InvokerGatewayResponseBodyRead | undefined = input.bodyRead
    ? {
        bodyText: input.bodyRead.bodyText,
        firstChunkAtMs: input.bodyRead.firstChunkAtMs,
        endedAtMs: input.bodyRead.endedAtMs,
        sizeBytes: input.bodyRead.sizeBytes,
        truncated: input.bodyRead.truncated,
      }
    : input.captureResponseBody
      ? undefined
      : {
          bodyText: '',
          firstChunkAtMs: null,
          endedAtMs: input.now(),
          sizeBytes: 0,
          truncated: false,
        };
  await writeGatewayTelemetry({
    origin: 'gateway',
    telemetryMetering: input.telemetryMetering,
    traceStore: input.traceStore,
    gatewayTelemetrySink: input.gatewayTelemetrySink,
    traceSummaryMaterializationQueue: input.traceSummaryMaterializationQueue,
    projectActivationStore: input.projectActivationStore,
    blobStore: input.blobStore,
    traceCapture: input.traceCapture,
    organizationId: input.organizationId,
    extraSpans: input.extraSpans,
    requestSummary: input.requestSummary,
    contributeTelemetry: input.contributeTelemetry,
    response: input.response,
    responseShape: input.responseShape,
    attemptSpans: input.attemptSpans,
    startedAtMs: input.startedAtMs,
    now: input.now,
    previewBytes: input.previewBytes,
    maxResponseCaptureBytes: input.maxResponseCaptureBytes,
    ...(bodyRead ? { bodyRead } : {}),
    pricingModels: input.pricingModels,
    loadPricingModels: input.loadPricingModels,
    onNormalizedTraceTelemetry: input.onNormalizedTraceTelemetry,
    onResponseSummary: async (responseSummary) => {
      // Post-delivery background audit observations: the client response was
      // already handed off; awaiting here only gates the span write.
      await input.waitObservations?.();
      // When an output guardrail replaced the client response with a block,
      // the parsed usage comes from the stashed upstream body instead of the
      // 409 body the client sees — settlement charges what the provider served.
      const effectiveUsage = responseSummary.usage ?? input.usageOverride;
      const hasUsage = Boolean(effectiveUsage);
      const pricingModels =
        input.pricingModels ?? (hasUsage ? await input.loadPricingModels?.() : undefined);
      const costSummary = effectiveUsage
        ? { ...responseSummary, usage: effectiveUsage }
        : responseSummary;
      const actualCostUsd = hasUsage
        ? actualGatewayCostUsd({
            requestSummary: input.requestSummary,
            responseSummary: costSummary,
            pricingModels,
          })
        : null;
      const actualTokens = hasUsage ? actualGatewayTokens(costSummary) : null;
      // Gateway requests settle their neutral usage reservation on completion.
      await settleOrCancelGatewayUsageReservations({
        store: input.usageLimitStore,
        reservations: input.usageReservations,
        actuals: usageSettlementActuals({ actualCostUsd, actualTokens }),
        status: responseSummary.status,
        nowMs: bodyRead?.endedAtMs ?? input.now(),
      });
    },
  });
}

interface GatewayTelemetryCaptureInput {
  telemetryMetering?: GatewayServiceRequestInput['opts']['telemetryMetering'];
  traceStore?: TraceStore;
  gatewayTelemetrySink?: GatewayTelemetrySink;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  projectActivationStore?: ProjectActivationStore;
  blobStore?: BlobStore;
  traceCapture?: GatewayTraceCaptureConfig;
  organizationId: string;
  requestSummary: GatewayRequestSummary;
  /** In-memory capability projection factory materialized before sink writes. */
  contributeTelemetry?: (endedAtMs: number) => GatewayTelemetryContribution;
  /** Normalized model-review spans attached under this request trace. */
  extraSpans?: readonly OTelSpan[];
  response: Response;
  responseShape: string;
  attemptSpans: OTelSpan[];
  modelCreditReservation?: GatewayAttemptResult['modelCreditReservation'];
  usageReservations: GatewayUsageReservation[];
  pricingModels?: readonly ModelPrice[];
  loadPricingModels?: () => Promise<readonly ModelPrice[] | undefined>;
  usageLimitStore?: GatewayUsageLimitStore;
  startedAtMs: number;
  now: () => number;
  previewBytes: number;
  maxResponseCaptureBytes: number;
  captureResponseBody: boolean;
  bodyRead?: GatewayResponseBodyRead;
  /** Usage parsed from the stashed upstream body when a guardrail replaced
   * the client response with a block response. */
  usageOverride?: GatewayUsage;
  /** Awaited post-delivery before the span is written; waits for background
   * audit observation tasks and refreshes the decision list. */
  waitObservations?: () => Promise<void>;
  onNormalizedTraceTelemetry?: (telemetry: GatewayNormalizedTraceTelemetry) => Promise<void> | void;
}

function responseWithGatewayTelemetrySampling(args: {
  routeInput: GatewayServiceRequestInput;
  response: Response;
  requestSummary: GatewayRequestSummary;
  telemetry: GatewayResponseTelemetryState;
  usageOverride?: GatewayUsage;
  waitObservations?: () => Promise<void>;
  extraSpans?: readonly OTelSpan[];
  startedAtMs: number;
  clientChunkTransform?: (chunk: Uint8Array) => Uint8Array;
  clientChunkFlush?: () => Uint8Array | null;
}): Response {
  return sampleGatewayTelemetryResponse({
    response: args.response,
    requestId: args.requestSummary.id,
    maxBytes: args.routeInput.maxResponseCaptureBytes,
    now: args.routeInput.now,
    runBackgroundTask: args.routeInput.runBackgroundTask,
    ...(args.clientChunkTransform
      ? {
          clientChunkTransform: args.clientChunkTransform,
          clientChunkFlush: args.clientChunkFlush,
        }
      : {}),
    onFinished: (bodyRead) =>
      captureGatewayTelemetry({
        traceStore: args.routeInput.opts.traceStore,
        gatewayTelemetrySink: args.routeInput.opts.gatewayTelemetrySink,
        telemetryMetering: args.routeInput.opts.telemetryMetering,
        traceSummaryMaterializationQueue: args.routeInput.opts.traceSummaryMaterializationQueue,
        projectActivationStore: args.routeInput.opts.projectActivationStore,
        blobStore: args.routeInput.opts.blobStore,
        traceCapture: args.telemetry.traceCapture,
        organizationId: args.telemetry.organizationId,
        extraSpans: args.extraSpans,
        requestSummary: args.requestSummary,
        contributeTelemetry: args.telemetry.contributeTelemetry,
        response: responseWithoutBody(args.response),
        responseShape: args.telemetry.responseShape,
        attemptSpans: args.telemetry.attemptSpans,
        modelCreditReservation: args.telemetry.modelCreditReservation,
        usageReservations: args.telemetry.usageReservations,
        pricingModels: args.telemetry.pricingModels,
        loadPricingModels: args.telemetry.loadPricingModels,
        usageLimitStore: args.routeInput.opts.usageLimitStore,
        startedAtMs: args.startedAtMs,
        now: args.routeInput.now,
        previewBytes: args.routeInput.previewBytes,
        maxResponseCaptureBytes: args.routeInput.maxResponseCaptureBytes,
        captureResponseBody: false,
        bodyRead: { ...bodyRead, skipped: false },
        ...(args.usageOverride ? { usageOverride: args.usageOverride } : {}),
        ...(args.waitObservations ? { waitObservations: args.waitObservations } : {}),
      }),
  });
}
