import { isManagedModelReference } from '../routing/managed-project.js';
import { readResponseTextWithLimit } from '../attempt/response.js';
import { isEventStream, sseData, sseTransform } from '../http/streams.js';
import { extractResponseMetadata } from './metadata.js';
import { normalizeGatewayTokenUsage } from '../usage/tokens.js';
import type { GatewayAttemptPipelineContext, GatewayPlugin } from './pipeline.js';

const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Engine-level usage capture for the *selected* attempt: every vendor response
 * is normalized into `attempt.runtimeUsage` (JSON bodies and SSE final usage
 * frames alike), so billing plugins read one field regardless of provider.
 *
 * Install only where a settlement plugin consumes the value: it wraps the
 * upstream stream to observe SSE frames, so it must not blanket every BYOK call.
 */
export function createUsageCapturePlugin(): GatewayPlugin {
  return {
    id: 'provon.usage-capture',
    category: 'usage',
    version: 1,
    // Higher priority runs first: usage must be captured before the
    // model-credit reservation (provon.model-credit-reservation, priority 500)
    // reads it in after_attempt.
    priority: 600,
    phases: {
      after_attempt: async (ctxRaw) => {
        const ctx = ctxRaw as GatewayAttemptPipelineContext;
        if (!ctx.attempt) return;
        const response = ctx.upstreamResponse;
        if (!response?.ok) return;
        if (!isManagedModelReference(ctx.attempt.gatewayModel)) return;
        const provider = ctx.attempt.provider;
        if (isEventStream(response.headers) && response.body) {
          ctx.upstreamResponse = captureStreamUsage(response, provider, ctx);
          return;
        }
        const { bodyText, truncated } = await readResponseTextWithLimit(
          response,
          MAX_JSON_BODY_BYTES,
        );
        if (truncated) throw new Error('Upstream JSON response exceeds the body limit');
        const usage = extractResponseMetadata(provider, bodyText).usage;
        const normalized = normalizeGatewayTokenUsage(usage);
        if (normalized) ctx.attempt.runtimeUsage = normalized;
        ctx.upstreamResponse = new Response(bodyText, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      },
    },
  };
}

function captureStreamUsage(
  response: Response,
  provider: string,
  ctx: GatewayAttemptPipelineContext,
): Response {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  const stream = response.body!.pipeThrough(
    sseTransform(
      (block) => {
        const data = sseData(block);
        if (data && data !== '[DONE]') {
          const usage = extractResponseMetadata(provider, `data: ${data}\n\n`).usage;
          const normalized = normalizeGatewayTokenUsage(usage);
          if (normalized && ctx.attempt) ctx.attempt.runtimeUsage = normalized;
        }
        return [`${block}\n\n`];
      },
      () => [],
    ),
  );
  return new Response(stream, { status: response.status, headers });
}
