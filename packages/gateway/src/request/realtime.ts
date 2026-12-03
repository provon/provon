import type { RequestContext } from '@provon/auth/request-context';
import {
  assertAllowedGatewayOutboundUrl,
  type GatewayBaseUrlPolicy,
} from '../providers/base-url-policy.js';
import { applyGatewayProviderAuth } from '../providers/auth.js';
import {
  defaultGatewayProviderRegistry,
  type GatewayProviderRegistry,
} from '../providers/registry.js';
import { parseGatewayRequest } from './parse.js';
import { resolveGatewayRequest, type GatewayRoutingResolver } from '../routing/resolve.js';
import type { GatewayAttempt } from '../attempt/types.js';
import type {
  GatewayProjectRuntimeSnapshot,
  GatewayRuntimeHints,
  GatewayUpstreamResolver,
} from '../routing/types.js';
import { isRealtimeWebSocketPath, stripModelProviderPrefix } from '../openai-api/realtime.js';

export interface ResolveGatewayRealtimeConnectionsInput {
  requestContext: RequestContext;
  request: Request;
  path: string;
  upstreamResolver: GatewayUpstreamResolver;
  routingResolver?: GatewayRoutingResolver;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
  runtimeHints?: GatewayRuntimeHints;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
  providerRegistry?: GatewayProviderRegistry;
}

export interface GatewayPreparedRealtimeConnection {
  attempt: GatewayAttempt;
  requestedModel: string;
  model: string;
  httpUrl: string;
  websocketUrl: string;
  headers: Headers;
}

export class GatewayRealtimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GatewayRealtimeError';
  }
}

export async function resolveGatewayRealtimeConnections(
  input: ResolveGatewayRealtimeConnectionsInput,
): Promise<GatewayPreparedRealtimeConnection[]> {
  if (!isRealtimeWebSocketPath(input.path)) {
    throw new GatewayRealtimeError(
      'REALTIME_WEBSOCKET_PATH_UNSUPPORTED',
      'OpenAI Realtime WebSocket is available at /gateway/v1/realtime.',
      404,
    );
  }

  const requestedModel = realtimeModelFromRequest(input.request);
  if (!requestedModel) {
    throw new GatewayRealtimeError(
      'REALTIME_MODEL_REQUIRED',
      'The OpenAI Realtime WebSocket requires a model query parameter.',
      400,
    );
  }

  const requestBodyText = JSON.stringify({ model: requestedModel });
  const parsedRequest = parseGatewayRequest({
    bodyText: requestBodyText,
    path: input.path,
    requestUrl: input.request.url,
    providerRegistry: input.providerRegistry,
  });
  const resolved = await resolveGatewayRequest({
    requestContext: input.requestContext,
    request: input.request,
    requestBodyText,
    path: input.path,
    upstreamResolver: input.upstreamResolver,
    ...(input.routingResolver ? { routingResolver: input.routingResolver } : {}),
    ...(input.providerRegistry ? { providerRegistry: input.providerRegistry } : {}),
    parsedRequest,
    ...(input.runtimeSnapshot ? { runtimeSnapshot: input.runtimeSnapshot } : {}),
    ...(input.runtimeHints ? { runtimeHints: input.runtimeHints } : {}),
  });
  if (resolved.attempts.length === 0) {
    throw new GatewayRealtimeError(
      'UPSTREAM_NOT_CONFIGURED',
      'No upstream is configured for the requested Realtime model.',
      404,
    );
  }

  const connections: GatewayPreparedRealtimeConnection[] = [];
  for (const attempt of resolved.attempts) {
    const connection = prepareGatewayRealtimeConnection({
      attempt,
      requestUrl: input.request.url,
      incomingHeaders: input.request.headers,
      requestedModel,
      providerRegistry: input.providerRegistry,
    });
    await assertAllowedGatewayOutboundUrl(attempt, connection.httpUrl, {
      ...(input.baseUrlPolicy ?? {}),
      ...(input.providerRegistry ? { providerRegistry: input.providerRegistry } : {}),
    });
    connections.push(connection);
  }
  return connections;
}

export function prepareGatewayRealtimeConnection(input: {
  attempt: GatewayAttempt;
  requestUrl: string;
  incomingHeaders: Headers;
  requestedModel: string;
  providerRegistry?: GatewayProviderRegistry;
}): GatewayPreparedRealtimeConnection {
  const registry = input.providerRegistry ?? defaultGatewayProviderRegistry;
  const driverId = input.attempt.upstream.driverId ?? input.attempt.provider;
  const driver = registry.driver(driverId);
  if (!driver) {
    throw new GatewayRealtimeError(
      'REALTIME_PROVIDER_UNSUPPORTED',
      `Realtime is not supported for provider ${input.attempt.provider}.`,
      400,
    );
  }

  const httpUrl = realtimeHttpUrlForAttempt(
    input.attempt,
    driver.manifest.defaultBaseUrl ?? '',
    input.requestUrl,
    registry,
  );
  const auth = applyGatewayProviderAuth({
    url: httpUrl,
    headers: realtimeUpstreamHeaders(input.incomingHeaders),
    authScheme:
      input.attempt.upstream.authScheme ??
      (registry.normalize(driverId) === 'azure' && input.attempt.upstream.apiKey.startsWith('ek_')
        ? { kind: 'bearer' as const }
        : driver.manifest.authScheme),
    apiKey: input.attempt.upstream.apiKey,
  });
  for (const [key, value] of Object.entries(input.attempt.upstream.headers ?? {})) {
    auth.headers.set(key, value);
  }

  return {
    attempt: input.attempt,
    requestedModel: input.requestedModel,
    model: input.attempt.upstreamModel ?? stripModelProviderPrefix(input.requestedModel),
    httpUrl: auth.url,
    websocketUrl: websocketUrlFromHttpUrl(auth.url),
    headers: auth.headers,
  };
}

function realtimeModelFromRequest(request: Request): string | null {
  const model = new URL(request.url).searchParams.get('model');
  return model?.trim() || null;
}

function realtimeHttpUrlForAttempt(
  attempt: GatewayAttempt,
  defaultBaseUrl: string,
  requestUrl: string,
  registry: GatewayProviderRegistry = defaultGatewayProviderRegistry,
): string {
  const base = (attempt.upstream.baseUrl ?? defaultBaseUrl ?? '').replace(/\/$/, '');
  const source = new URL(requestUrl);
  const provider = registry.normalize(attempt.provider);
  const target =
    provider === 'azure' ? new URL(`${base}/openai/v1/realtime`) : new URL(`${base}/realtime`);
  for (const [key, value] of source.searchParams.entries()) {
    if (key === 'model' || target.searchParams.has(key)) continue;
    target.searchParams.append(key, value);
  }
  target.searchParams.set(
    'model',
    stripModelProviderPrefix(attempt.upstreamModel ?? source.searchParams.get('model') ?? ''),
  );
  return target.toString();
}

function websocketUrlFromHttpUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else {
    throw new GatewayRealtimeError(
      'REALTIME_UPSTREAM_URL_INVALID',
      'Realtime upstream URL must use http or https.',
      500,
    );
  }
  return url.toString();
}

function realtimeUpstreamHeaders(incoming: Headers): Headers {
  const headers = new Headers();
  for (const [key, value] of incoming.entries()) {
    const lower = key.toLowerCase();
    if (
      lower === 'host' ||
      lower === 'authorization' ||
      lower === 'content-length' ||
      lower === 'cookie' ||
      lower === 'x-api-key' ||
      lower === 'connection' ||
      lower === 'upgrade' ||
      lower === 'keep-alive' ||
      lower === 'transfer-encoding' ||
      lower.startsWith('sec-websocket-') ||
      lower.startsWith('x-provon-')
    ) {
      continue;
    }
    headers.set(key, value);
  }
  return headers;
}
