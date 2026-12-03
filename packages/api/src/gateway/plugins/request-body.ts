import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';
import { isTextualGatewayRequest, readRequestBody } from './http-body.js';
import { gatewayParsedRequest } from './parsed-request.js';

/** A bounded single read; authentication can call it before any body transform. */
export async function readGatewayRequestBody(
  ctx: GatewayPipelineContext,
  maxBytes: number,
): Promise<Response | void> {
  if (ctx.requestBodyBytes !== undefined) return;
  const rawBody = await readRequestBody(ctx.request, maxBytes);
  if (rawBody instanceof Response) return rawBody;
  ctx.requestBodyText = rawBody.bodyText;
  ctx.requestBodyBytes = rawBody.bodyBytes;
}
export function createRequestBodyPlugin(input: {
  maxBodyBytes: number;
  maxJsonBodyBytes: number;
  opts: { providerRegistry?: GatewayProviderRegistry };
}): GatewayPlugin {
  return {
    id: 'provon.request-body',
    category: 'system',
    version: 1,
    priority: 900,
    phases: {
      preflight: async (ctx) => {
        const denial = await readGatewayRequestBody(
          ctx,
          isTextualGatewayRequest(ctx.request.headers)
            ? input.maxJsonBodyBytes
            : input.maxBodyBytes,
        );
        if (denial) return { kind: 'respond', response: denial };
        const parsed = gatewayParsedRequest(input, ctx);
        if (ctx.request.headers.get('content-type')?.includes('application/json') && !parsed.body)
          return {
            kind: 'respond',
            response: Response.json(
              { error: { code: 'INVALID_JSON', message: 'Request body must be a JSON object' } },
              { status: 400 },
            ),
          };
      },
    },
  };
}
