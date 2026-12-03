import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import { parseGatewayRequest, type GatewayParsedRequest } from '@provon/gateway/request/parse';
import type { GatewayProviderRegistry } from '@provon/gateway/providers/registry';

export function gatewayParsedRequest(
  input: { opts: { providerRegistry?: GatewayProviderRegistry } },
  ctx: GatewayPipelineContext,
): GatewayParsedRequest {
  if (ctx.parsedRequest?.bodyText === ctx.requestBodyText) return ctx.parsedRequest;
  const parsed = parseGatewayRequest({
    bodyText: ctx.requestBodyText,
    path: ctx.path,
    requestUrl: ctx.request.url,
    providerRegistry: input.opts.providerRegistry,
    knownProviderIds: ctx.runtimeSnapshot?.targets.map((target) => target.provider),
  });
  ctx.parsedRequest = parsed;
  return parsed;
}
