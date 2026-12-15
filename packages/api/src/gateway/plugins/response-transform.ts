import { actorApiKeyId, actorUserId } from '@provon/auth/request-context';
import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import {
  extractGatewayContextAttributes,
  resolveGatewayTraceBoundary,
} from '@provon/gateway/request/context';
import { defaultGatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
import type { GatewayParsedRequest } from '@provon/gateway/request/parse';
import {
  guardrailAttributes,
  guardrailCheckEvents,
  guardrailEvents,
  guardrailParallelChecksAttributes,
} from '@provon/guardrails/telemetry';
import type { GatewayAttemptResult } from '@provon/gateway/attempt/types';
import type {
  GatewayObservabilitySettings,
  GatewayRequestSummary,
  GatewayTelemetryContribution,
} from '@provon/gateway/telemetry/types';
import type { ModelPrice } from '@provon/model-pricing/types';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { isTextualGatewayRequest } from './http-body.js';
import { gatewayParsedRequest } from './parsed-request.js';
import { gatewayPricingModels } from './model-pricing.js';
import {
  GATEWAY_PLUGIN_STATE,
  requireGatewayExecution,
  requireGatewayRequestContext,
  stateValue,
  usageReservations,
  type GatewayResolvedRequestContext,
} from './state.js';
import {
  guardrailChecksOf,
  guardrailDecisionsOf,
  guardrailMode,
  guardrailParallelChecksOf,
} from './guardrails/state.js';
import { hasGatewayTelemetryWriter, type GatewayResponseTelemetryState } from './telemetry.js';

export function createGatewayResponseTransformPlugin(
  input: GatewayServiceRequestInput,
): GatewayPlugin {
  return {
    id: 'provon.response-transform',
    category: 'transform',
    version: 1,
    priority: 1000,
    phases: {
      response_transform: (ctx) => {
        // Pre-execution responses (exact-response-cache hits, preflight
        // rejections, paused-gateway 503s) carry no execution record; the
        // output guardrails still see them, but response wrapping has nothing
        // to wrap.
        if (!ctx.execution) return;
        const requestContext = requireGatewayRequestContext(ctx);
        const execution = requireGatewayExecution(ctx);
        const observability = stateValue<GatewayObservabilitySettings | null>(
          ctx,
          GATEWAY_PLUGIN_STATE.observability,
        );
        const guardrailDecisions = guardrailDecisionsOf(ctx);
        const decisionActions = guardrailDecisions.map((decision) => decision.action);
        const contributeGuardrailTelemetry = (endedAtMs: number): GatewayTelemetryContribution => {
          const decisions = guardrailDecisionsOf(ctx);
          return {
            attributes: {
              ...guardrailParallelChecksAttributes(guardrailParallelChecksOf(ctx)),
              ...guardrailAttributes({ mode: guardrailMode(ctx), decisions }),
            },
            events: [
              ...guardrailCheckEvents(guardrailChecksOf(ctx)),
              ...guardrailEvents(decisions, endedAtMs),
            ],
          };
        };
        const requestMetadata = gatewayParsedRequest(input, ctx).metadata;
        const contextAttributes = extractGatewayContextAttributes(ctx.request.headers);
        const traceCapture = observability?.traceCapture;
        const textualRequest = isTextualGatewayRequest(ctx.request.headers);
        const shouldPrepareGatewayTrace =
          (traceCapture?.mode ?? defaultGatewayTraceCaptureConfig().mode) !== 'off' &&
          hasGatewayTelemetryWriter(input.opts);
        const requestSummary = requestSummaryForExecution({
          requestId: ctx.requestId,
          requestContext,
          path: ctx.path,
          rawBody: ctx.requestBodyText,
          ...(ctx.requestBodyBytes ? { rawBodyBytes: ctx.requestBodyBytes } : {}),
          request: ctx.request,
          requestMetadata,
          bodyAttachment:
            textualRequest && shouldPrepareGatewayTrace && ctx.requestBodyText.length > 0
              ? {
                  contentType: ctx.request.headers.get('content-type') ?? 'application/json',
                  content: ctx.requestBodyText,
                  source: 'request_body',
                }
              : null,
          execution,
          contextAttributes,
          previewBytes: input.previewBytes,
          decisionActions,
        });

        // The HTTP pipeline initialized the client response before response plugins.
        // Never overwrite a transform performed by another plugin.
        ctx.state.set(GATEWAY_PLUGIN_STATE.responseTelemetry, {
          organizationId: requestContext.organizationId,
          traceCapture,
          requestSummary,
          // In-memory only: materialized into the serializable summary at
          // telemetry finalization so it can cross the durable queue boundary.
          contributeTelemetry: contributeGuardrailTelemetry,
          responseShape: execution.responseShape,
          attemptSpans: execution.attemptSpans,
          modelCreditReservation:
            'modelCreditReservation' in execution ? execution.modelCreditReservation : undefined,
          usageReservations: usageReservations(ctx),
          pricingModels:
            stateValue<readonly ModelPrice[] | null>(ctx, GATEWAY_PLUGIN_STATE.modelPricing) ??
            undefined,
          loadPricingModels: () => gatewayPricingModels(input, ctx),
        } satisfies GatewayResponseTelemetryState);
      },
    },
  };
}

function requestSummaryForExecution(input: {
  requestId: string;
  requestContext: GatewayResolvedRequestContext;
  path: string;
  rawBody: string;
  rawBodyBytes?: Uint8Array;
  request: Request;
  requestMetadata: GatewayParsedRequest['metadata'];
  bodyAttachment: GatewayRequestSummary['bodyAttachment'];
  execution: GatewayAttemptResult;
  contextAttributes: GatewayRequestSummary['contextAttributes'];
  previewBytes: number;
  decisionActions: readonly string[];
}): GatewayRequestSummary {
  const traceBoundary = resolveGatewayTraceBoundary(input.request.headers, input.requestId);
  return {
    id: input.requestId,
    traceId: traceBoundary.traceId,
    traceRootSpanId: traceBoundary.rootSpanId,
    project: input.requestContext.projectId,
    actorType: input.requestContext.actor.type,
    actorUserId: actorUserId(input.requestContext.actor),
    actorApiKeyId: actorApiKeyId(input.requestContext.actor),
    provider: 'unified',
    upstreamProvider: input.execution.attempt.provider,
    upstreamAuthType: input.execution.attempt.authType,
    target: input.execution.attempt.upstream.target ?? null,
    credential: input.execution.attempt.upstream.credential ?? null,
    method: input.request.method,
    path: input.path,
    upstreamUrl: input.execution.upstreamUrl,
    requestModel:
      input.execution.attempt.upstreamModel ?? input.requestMetadata.requestModel ?? null,
    stream: input.requestMetadata.stream,
    bodySizeBytes: input.rawBodyBytes?.byteLength ?? utf8Size(input.rawBody),
    bodyPreview: isTextualGatewayRequest(input.request.headers)
      ? previewText(input.rawBody, input.previewBytes)
      : null,
    bodyAttachment: input.bodyAttachment,
    contextAttributes: input.contextAttributes,
    genAI: input.requestMetadata.requestGenAI,
    decisionActions: input.decisionActions,
  };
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
