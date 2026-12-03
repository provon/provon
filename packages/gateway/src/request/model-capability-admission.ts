import { parseGatewayRequest } from './parse.js';
import { estimateGatewayRequestTokens } from '../usage/limits.js';
import type { GatewayPipelineContext, GatewayPlugin, GatewayPluginResult } from './pipeline.js';

/** Conservative capability bounds for the model the request references. */
export interface ModelCapabilityCaps {
  inputCapTokens: number;
  outputCapTokens: number;
}

export interface ModelCapabilityAdmissionOptions {
  /** Returns caps for a raw model reference; null means the model is not served here. */
  resolveCaps(model: string): ModelCapabilityCaps | null;
  /** Models whose requests are admitted without caps (null return skips admission). */
  enabled?(ctx: GatewayPipelineContext): boolean;
}

/**
 * Enforces a served model's certified capability bounds before execution:
 * - output limit is one normalized field and never exceeds the cap;
 * - estimated input + output stays within the context cap;
 * - only text chat content is admitted (multimodal bindings stay opt-in later).
 *
 * It rewrites the parsed body so downstream phases and the upstream call all
 * observe the same single output-limit field.
 */
export function createModelCapabilityAdmissionPlugin(
  options: ModelCapabilityAdmissionOptions,
): GatewayPlugin {
  return {
    id: 'provon.model-capability-admission',
    category: 'transform',
    version: 1,
    priority: 1000,
    phases: {
      request_transform: (ctx) => admit(ctx, options),
    },
  };
}

function admit(
  ctx: GatewayPipelineContext,
  options: ModelCapabilityAdmissionOptions,
): GatewayPluginResult {
  if (options.enabled && !options.enabled(ctx)) return undefined;
  // Cheap pre-guard: non-official requests skip the parse entirely.
  if (!ctx.requestBodyText.includes('provon/')) return undefined;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(ctx.requestBodyText) as Record<string, unknown>;
  } catch {
    return deny(400, 'bad_json');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return deny(400, 'bad_request');

  const model = typeof body['model'] === 'string' ? body['model'] : '';
  const caps = options.resolveCaps(model);
  if (!caps) return undefined;

  if (Array.isArray(body['messages'])) {
    for (const message of body['messages'] as unknown[]) {
      if (!message || typeof message !== 'object') return deny(400, 'bad_message');
      const content = (message as Record<string, unknown>)['content'];
      if (
        content != null &&
        typeof content !== 'string' &&
        (!Array.isArray(content) ||
          content.some(
            (part) => !part || part['type'] !== 'text' || typeof part['text'] !== 'string',
          ))
      )
        return deny(400, 'multimodal_not_supported');
    }
  }

  if (
    body['max_completion_tokens'] !== undefined &&
    body['max_tokens'] !== undefined &&
    body['max_completion_tokens'] !== body['max_tokens']
  )
    return deny(400, 'conflicting_output_limits');

  const requestedOutput =
    integerField(body['max_completion_tokens']) ??
    integerField(body['max_tokens']) ??
    caps.outputCapTokens;
  if (requestedOutput <= 0 || requestedOutput > caps.outputCapTokens)
    return deny(400, 'output_exceeds_cap');

  // Emit exactly one output-limit field, preserving the caller's vocabulary.
  const usesCompletionTokens = body['max_completion_tokens'] !== undefined;
  delete body['max_tokens'];
  delete body['max_completion_tokens'];
  if (usesCompletionTokens) body['max_completion_tokens'] = requestedOutput;
  else body['max_tokens'] = requestedOutput;

  const estimatedTotal = estimateGatewayRequestTokens({
    requestBodyText: ctx.requestBodyText,
    body,
  });
  if (estimatedTotal > caps.inputCapTokens) return deny(400, 'input_exceeds_cap');

  if (body['stream'] === true)
    body['stream_options'] = {
      ...((body['stream_options'] as object | undefined) ?? {}),
      include_usage: true,
    };

  const text = JSON.stringify(body);
  ctx.requestBodyText = text;
  ctx.requestBodyBytes = new TextEncoder().encode(text);
  ctx.parsedRequest = parseGatewayRequest({
    path: ctx.path,
    bodyText: text,
    requestUrl: ctx.request.url,
  });
  return undefined;
}

function integerField(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function deny(status: number, code: string): GatewayPluginResult {
  return {
    kind: 'respond',
    response: new Response(JSON.stringify({ error: { code } }), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  };
}
