import {
  prepareOutputGuardrails,
  reviewOutputGuardrails,
  outputGuardrailReadFailure,
  type OutputGuardrailCheck,
} from '@provon/guardrails/output-review';
import { responseEndpointFromPath } from '@provon/gateway/request/response-endpoint';
import { isDecisions } from '@provon/gateway/providers/endpoints';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { ComposedGatewayObservabilitySettings } from '../../settings/document.js';
import { assembleProtectedSegment } from '@provon/gateway/request/protected-response';
import { extractResponseMetadata } from '@provon/gateway/request/metadata';
import {
  responseContent,
  rewriteResponseContent,
  responseContentTransform,
  type GatewayResponseContent,
} from '@provon/gateway/request/response-content';
import type { GuardrailConfig, GuardrailDecision } from '@provon/guardrails/types';
import { OutputGuardrailScanner } from '@provon/guardrails/output-scanner';
import { extractSystemPromptText } from '@provon/guardrails/rules/system-prompt-leak/system-prompt';
import type { SensitiveValueReplacer } from '@provon/guardrails/sensitive/pseudonym';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { gatewayParsedRequest } from '../parsed-request.js';
import {
  isGatewayEventStreamResponse,
  isTextualGatewayResponse,
  readTextStreamWithLimit,
} from '../http-body.js';
import { GATEWAY_PLUGIN_STATE, stateValue } from '../state.js';
import {
  GUARDRAIL_STATE,
  appendGuardrailCheck,
  appendGuardrailDecision,
  configuredGuardrailPlugins,
  guardrailDecisionsOf,
  valueReplacerFor,
  redactionVault,
  registerGuardrailObservation,
} from './state.js';
import { guardrailBlockResponse } from './block-response.js';
import { resolveCheckerContextWindow } from './checker-model.js';
import { guardrailModelCapabilitiesFor } from './model-capabilities.js';
import { guardrailVerdictCache } from './verdict-cache.js';
import { createGuardrailJsonValidator } from './json-schema.js';
import { jsonErrorResponse } from '../../../http/hono/responses.js';

/** The single owner of guardrail response reads, candidate assembly and delivery. */
export function createGatewayOutputGuardrailPlugin(
  input: GatewayServiceRequestInput,
): GatewayPlugin {
  return {
    id: 'provon.guard.output',
    category: 'guardrail',
    version: 1,
    priority: 690,
    phases: {
      response_transform: async (ctx) => {
        // Decision answers are typed probability payloads, not chat content.
        // Reading them as a chat response would fail unsupported-endpoint
        // handling and block every decision call.
        if (isDecisions(ctx.path)) return;
        const config = stateValue<ComposedGatewayObservabilitySettings | null>(
          ctx,
          GATEWAY_PLUGIN_STATE.observability,
        )?.guardrails;
        if (!config || config.mode === 'off' || !ctx.response?.ok) return;
        const plan = prepareOutputGuardrails(
          config,
          configuredGuardrailPlugins(input, ctx),
          requestBodyFor(input, ctx),
        );
        const { checks } = plan;
        if (!checks.length) return;
        const eventStream = isGatewayEventStreamResponse(ctx.response.headers);
        if (!eventStream && !isTextualGatewayResponse(ctx.response.headers)) return;
        const replacer = await valueReplacerFor(input, ctx);
        const strict = plan.buffered;
        if (eventStream && !strict) {
          const modelChecks = checks.filter(
            (check) =>
              check.execution === 'model' ||
              (check.audit && !plan.streamRules.includes(check.rule)),
          );
          if (modelChecks.length && ctx.response.body) {
            const [client, audit] = ctx.response.body.tee();
            const original = ctx.response;
            ctx.response = responseWithBody(original, client);
            const task = inspectBufferedOutput(
              input,
              ctx,
              config,
              modelChecks,
              audit,
              true,
              replacer,
              false,
            ).then(() => undefined);
            registerGuardrailObservation(ctx, task);
            input.runBackgroundTask?.(task);
          }
          if (plan.streamRules.length && ctx.response.body) {
            const endpoint = responseEndpointFromPath(ctx.path);
            if (!endpoint) {
              const decision = outputGuardrailReadFailure(checks, 'unsupported_endpoint', true);
              appendGuardrailDecision(ctx, decision);
              void ctx.response.body.cancel().catch(() => undefined);
              ctx.response = guardrailBlockResponse({
                decision,
                decisions: guardrailDecisionsOf(ctx),
                requestId: ctx.requestId,
              });
              return;
            }
            const scanner = new OutputGuardrailScanner(
              config,
              plan.streamRules,
              redactionVault(ctx),
              replacer,
              systemPromptFor(input, ctx),
              (record) => appendGuardrailCheck(ctx, record),
              input.now,
            );
            const original = ctx.response;
            ctx.response = responseWithBody(
              original,
              original.body!.pipeThrough(
                responseContentTransform(
                  endpoint,
                  async (content) => {
                    const replacements: { location: { path: string }; text: string }[] = [];
                    for (const item of content) {
                      const result = await scanner.evaluateContent(item, item.key, item.update);
                      const decisions =
                        result.decisions ?? (result.decision ? [result.decision] : []);
                      for (const decision of decisions) appendGuardrailDecision(ctx, decision);
                      if (
                        decisions.some(
                          (decision) =>
                            decision.action === 'block' ||
                            (decision.action === 'transform' && result.boundaryMatch),
                        )
                      )
                        throw new Error('guardrail_output_blocked');
                      if (result.redactedChunkText !== null)
                        replacements.push({
                          location: item.location,
                          text: result.redactedChunkText,
                        });
                    }
                    return replacements;
                  },
                  input.maxResponseCaptureBytes,
                ),
              ),
            );
          }
          return;
        }
        if (strict && ctx.response.body) {
          const original = ctx.response;
          const outcome = await inspectBufferedOutput(
            input,
            ctx,
            config,
            checks,
            original.body!,
            eventStream,
            replacer,
            true,
          );
          if (outcome.block)
            ctx.response = guardrailBlockResponse({
              decision: outcome.block,
              decisions: guardrailDecisionsOf(ctx),
              requestId: ctx.requestId,
            });
          else if (outcome.replay) ctx.response = responseWithBody(original, outcome.replay);
          return;
        }
        const original = ctx.response;
        const body = await readTextStreamWithLimit(original.body, input.maxResponseCaptureBytes);
        if (body instanceof Error) {
          ctx.response = jsonErrorResponse(
            500,
            'GATEWAY_RESPONSE_TOO_LARGE',
            `response body exceeds ${input.maxResponseCaptureBytes} bytes`,
          );
          return;
        }
        const outcome = await inspectOutputText(
          input,
          ctx,
          config,
          checks,
          body,
          body,
          replacer,
          false,
        );
        if (outcome.block) {
          captureUsage(ctx, body);
          ctx.response = guardrailBlockResponse({
            decision: outcome.block,
            decisions: guardrailDecisionsOf(ctx),
            requestId: ctx.requestId,
          });
          return;
        }
        ctx.response = responseWithBody(original, outcome.bodyText);
      },
    },
  };
}

async function inspectBufferedOutput(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
  config: GuardrailConfig,
  checks: readonly OutputGuardrailCheck[],
  body: ReadableStream<Uint8Array>,
  eventStream: boolean,
  replacer: SensitiveValueReplacer | undefined,
  delivery: boolean,
): Promise<{ block: GuardrailDecision | null; replay?: Uint8Array | string }> {
  const endpoint = responseEndpointFromPath(ctx.path);
  if (!endpoint) {
    const decision = outputGuardrailReadFailure(checks, 'unsupported_endpoint', delivery);
    appendGuardrailDecision(ctx, decision);
    if (delivery && decision.action === 'block') void body.cancel().catch(() => undefined);
    return { block: delivery && decision.action === 'block' ? decision : null };
  }
  const buffered = await assembleProtectedSegment({
    body,
    endpoint,
    isEventStream: eventStream,
    now: input.now,
    maxBytes: Math.min(...checks.map((c) => c.maxBytes)),
    maxMs: Math.min(...checks.map((c) => c.maxMs)),
    signal: ctx.request?.signal,
  });
  if (buffered.status !== 'complete') {
    const decision = outputGuardrailReadFailure(checks, buffered.status, delivery);
    appendGuardrailDecision(ctx, decision);
    if (delivery && ctx.execution && buffered.usage)
      ctx.state.set(GUARDRAIL_STATE.blockUsage, buffered.usage);
    return { block: delivery ? decision : null };
  }
  const rawText = new TextDecoder().decode(buffered.segment.replay);
  const candidate =
    eventStream || buffered.segment.text || buffered.segment.toolCalls.length
      ? buffered.segment.segment
      : rawText;
  const outcome = await inspectOutputText(
    input,
    ctx,
    config,
    checks,
    rawText,
    candidate,
    replacer,
    eventStream,
    !delivery,
    buffered.segment.content,
  );
  if (outcome.block && ctx.execution && buffered.usage)
    ctx.state.set(GUARDRAIL_STATE.blockUsage, buffered.usage);
  return { block: outcome.block, replay: eventStream ? buffered.segment.replay : outcome.bodyText };
}

async function inspectOutputText(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
  config: GuardrailConfig,
  checks: readonly OutputGuardrailCheck[],
  bodyText: string,
  candidate: string,
  replacer: SensitiveValueReplacer | undefined,
  bufferedStream: boolean,
  background = false,
  assembledContent?: readonly GatewayResponseContent[],
): Promise<{ block: GuardrailDecision | null; bodyText: string }> {
  const endpoint = responseEndpointFromPath(ctx.path);
  let content: readonly GatewayResponseContent[] | undefined = assembledContent;
  if (endpoint && !content) {
    if (!bufferedStream) {
      try {
        const parsed = JSON.parse(bodyText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
          content = responseContent(endpoint, parsed);
      } catch {
        /* Plain text responses have no JSON envelope. */
      }
    }
  }
  const reviewCandidate = content
    ? JSON.stringify({
        text: content
          .filter((item) => item.kind === 'text')
          .map((item) => item.text)
          .join('\n'),
        tool_calls: content
          .filter((item) => item.kind === 'tool_arguments')
          .map((item) => ({ name: item.toolName, arguments: item.text })),
      })
    : candidate;
  const result = await reviewOutputGuardrails({
    config,
    checks,
    bodyText,
    candidate: reviewCandidate,
    content,
    requestBody: requestBodyFor(input, ctx),
    endpoint: responseEndpointFromPath(ctx.path),
    bufferedStream,
    vault: redactionVault(ctx),
    valueReplacer: replacer,
    systemPrompt: systemPromptFor(input, ctx),
    ...guardrailModelCapabilitiesFor(input, ctx),
    verdictCache: guardrailVerdictCache(
      JSON.stringify([ctx.requestContext?.organizationId, ctx.requestContext?.projectId]),
    ),
    resolveContextWindow: (model) => resolveCheckerContextWindow(input, ctx, model),
    signal: ctx.request?.signal,
    validateJsonSchema: createGuardrailJsonValidator(),
    onCheck: (record) => appendGuardrailCheck(ctx, record),
    now: input.now,
  });
  result.decisions.forEach((decision) => appendGuardrailDecision(ctx, decision));
  const tasks = result.observations.map((observation) =>
    observation.then((decisions) => {
      decisions.forEach((decision) => appendGuardrailDecision(ctx, decision));
    }),
  );
  if (background) await Promise.allSettled(tasks);
  else
    for (const task of tasks) {
      registerGuardrailObservation(ctx, task);
      input.runBackgroundTask?.(task);
    }
  let rewritten = result.bodyText;
  if (endpoint && content && !bufferedStream) {
    for (const decision of result.decisions) {
      if (decision.action === 'transform' && decision.replacementContent)
        rewritten = rewriteResponseContent(rewritten, endpoint, [
          {
            location: { path: decision.replacementContent.path },
            text: decision.replacementContent.text,
          },
        ]);
    }
  }
  return { block: result.blockingDecision, bodyText: rewritten };
}
function requestBodyFor(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): Record<string, unknown> | null {
  try {
    return gatewayParsedRequest(input, ctx).body;
  } catch {
    return null;
  }
}
function systemPromptFor(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): string | undefined {
  return extractSystemPromptText(requestBodyFor(input, ctx)) ?? undefined;
}
function captureUsage(ctx: GatewayPipelineContext, text: string): void {
  if (ctx.execution) {
    const usage = extractResponseMetadata(ctx.execution.attempt.provider, text).usage;
    if (usage) ctx.state.set(GUARDRAIL_STATE.blockUsage, usage);
  }
}
function responseWithBody(original: Response, body: BodyInit | Uint8Array): Response {
  const headers = new Headers(original.headers);
  headers.delete('content-length');
  return new Response(body as BodyInit, {
    status: original.status,
    statusText: original.statusText,
    headers,
  });
}
