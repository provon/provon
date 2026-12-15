import {
  semanticGuardrailEnforced,
  semanticUnprotectableDecision,
} from '@provon/guardrails/rules/semantic/enforcement';
import { isApiKeyAccessRestricted } from '@provon/auth/request-context';
import type { AuthResolver } from '@provon/auth/resolver';
import {
  GatewayRealtimeError,
  resolveGatewayRealtimeConnections,
  type GatewayPreparedRealtimeConnection,
} from '@provon/gateway/request/realtime';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import type { GatewayServiceRoutesOptions } from '../proxy/service-dependencies.js';
import { guardrailBlockResponse } from '../plugins/guardrails/block-response.js';
import type { ComposedGatewayObservabilitySettings } from '../settings/document.js';

type RuntimeWebSocket = WebSocket & { accept(): void };
const defaultGatewayRealtimeFetch: typeof fetch = (input, init) => fetch(input, init);

export interface HandleGatewayRealtimeWebSocketInput {
  opts: GatewayServiceRoutesOptions;
  authResolver: AuthResolver;
  runBackgroundTask?: (task: Promise<void>) => void;
  path: string;
  request: Request;
}

export async function handleGatewayRealtimeWebSocket(
  input: HandleGatewayRealtimeWebSocketInput,
): Promise<Response> {
  if (input.request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return jsonErrorResponse(
      426,
      'REALTIME_WEBSOCKET_REQUIRED',
      'OpenAI Realtime requires a WebSocket upgrade request.',
    );
  }

  const pairCtor = (globalThis as { WebSocketPair?: new () => Record<0 | 1, RuntimeWebSocket> })
    .WebSocketPair;
  if (!pairCtor) {
    return jsonErrorResponse(
      501,
      'REALTIME_WEBSOCKET_UNAVAILABLE',
      'This runtime cannot terminate WebSocket upgrade requests.',
    );
  }

  const prepared = await prepareGatewayRealtimeConnectionsForRequest(input);
  if (prepared instanceof Response) return prepared;
  let upstream: WebSocket | undefined;
  try {
    upstream = await connectWorkerRealtimeUpstream({
      connections: prepared.connections,
      fetchImpl: input.opts.fetchImpl ?? defaultGatewayRealtimeFetch,
    });
    const pair = new pairCtor();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    bridgeAcceptedWebSockets(server, upstream);

    const response = new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: WebSocket });
    await prepared.finishRequest?.('completed');
    return response;
  } catch (error) {
    if (upstream) safeClose(upstream, 1011, 'realtime bridge failed');
    await prepared
      .finishRequest?.(
        error instanceof GatewayRealtimeError &&
          error.code === 'REALTIME_UPSTREAM_CONNECTION_FAILED'
          ? 'completed'
          : 'platform_error',
      )
      .catch(() => undefined);
    return gatewayRealtimeErrorResponse(error);
  }
}

export interface PreparedGatewayRealtimeRequest {
  connections: GatewayPreparedRealtimeConnection[];
  /** Completes one connection request (not each frame), including handled upstream failures. */
  finishRequest?: (outcome: 'completed' | 'platform_error') => Promise<void>;
}

export async function prepareGatewayRealtimeConnectionsForRequest(
  input: HandleGatewayRealtimeWebSocketInput,
): Promise<PreparedGatewayRealtimeRequest | Response> {
  const requestContext = await resolveRequestContext(
    input.authResolver,
    input.request,
    undefined,
    input.runBackgroundTask,
  );
  if (isResponse(requestContext)) return requestContext;
  const capabilityError = requireApiKeyCapability(requestContext, 'gateway:invoke');
  if (capabilityError) return capabilityError;
  const reject = async (response: Response) => response;
  try {
    if (isApiKeyAccessRestricted(requestContext.actor)) {
      return await reject(
        jsonErrorResponse(429, 'INGESTION_SUSPENDED', 'project ingestion is suspended'),
      );
    }

    const runtimeSnapshot =
      (await input.opts.projectRuntimeResolver?.({
        requestContext,
        request: input.request,
        path: input.path,
        ...(input.runBackgroundTask ? { runBackgroundTask: input.runBackgroundTask } : {}),
      })) ?? null;
    if (runtimeSnapshot?.enabled === false) {
      return await reject(
        jsonErrorResponse(503, 'GATEWAY_PAUSED', 'gateway is paused for this project'),
      );
    }

    // Realtime bypasses the HTTP plugin pipeline, so an enforced semantic
    // guardrail cannot be applied here: refuse explicitly instead of silently
    // serving unprotected realtime traffic.
    if (
      semanticGuardrailEnforced({
        plugins: [...(input.opts.plugins ?? []), ...(runtimeSnapshot?.plugins ?? [])],
        guardrailsMode: (
          runtimeSnapshot?.observability as ComposedGatewayObservabilitySettings | undefined
        )?.guardrails?.mode,
      })
    ) {
      const decision = semanticUnprotectableDecision();
      return await reject(
        guardrailBlockResponse({
          decision,
          requestId: input.request.headers.get('x-provon-request-id') ?? 'realtime',
        }),
      );
    }

    const connections = await resolveGatewayRealtimeConnections({
      requestContext,
      request: input.request,
      path: input.path,
      upstreamResolver: input.opts.upstreamResolver,
      ...(input.opts.routingResolver ? { routingResolver: input.opts.routingResolver } : {}),
      ...(input.opts.providerRegistry ? { providerRegistry: input.opts.providerRegistry } : {}),
      ...(runtimeSnapshot ? { runtimeSnapshot } : {}),
      ...(input.opts.baseUrlPolicy ? { baseUrlPolicy: input.opts.baseUrlPolicy } : {}),
    });
    return { connections };
  } catch (error) {
    return gatewayRealtimeErrorResponse(error);
  }
}

async function connectWorkerRealtimeUpstream(input: {
  connections: readonly GatewayPreparedRealtimeConnection[];
  fetchImpl: typeof fetch;
}): Promise<WebSocket> {
  let lastFailure: string | null = null;
  for (const connection of input.connections) {
    const headers = new Headers(connection.headers);
    headers.set('upgrade', 'websocket');
    let response: Response;
    try {
      response = await input.fetchImpl(connection.websocketUrl, { method: 'GET', headers });
    } catch {
      lastFailure = 'Realtime upstream connection failed';
      continue;
    }
    const websocket = (response as Response & { webSocket?: RuntimeWebSocket }).webSocket;
    if (websocket) {
      websocket.accept();
      return websocket;
    }
    lastFailure = `${connection.attempt.provider} returned HTTP ${response.status}`;
    await response.body?.cancel().catch(() => undefined);
  }
  throw new GatewayRealtimeError(
    'REALTIME_UPSTREAM_CONNECTION_FAILED',
    lastFailure ?? 'Realtime upstream WebSocket connection failed.',
    502,
  );
}

function bridgeAcceptedWebSockets(client: WebSocket, upstream: WebSocket): void {
  let closed = false;
  const closeBoth = (code?: number, reason?: string) => {
    if (closed) return;
    closed = true;
    safeClose(client, code, reason);
    safeClose(upstream, code, reason);
  };

  client.addEventListener('message', (event) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(event.data);
  });
  upstream.addEventListener('message', (event) => {
    if (client.readyState === WebSocket.OPEN) client.send(event.data);
  });
  client.addEventListener('close', (event) => closeBoth(event.code, event.reason));
  upstream.addEventListener('close', (event) => closeBoth(event.code, event.reason));
  client.addEventListener('error', () => closeBoth(1011, 'client websocket error'));
  upstream.addEventListener('error', () => closeBoth(1011, 'upstream websocket error'));
}

function safeClose(socket: WebSocket, code?: number, reason?: string): void {
  if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) return;
  try {
    socket.close(code, reason);
  } catch {
    socket.close();
  }
}

function gatewayRealtimeErrorResponse(error: unknown): Response {
  if (error instanceof GatewayRealtimeError) {
    return jsonErrorResponse(error.status, error.code, error.message);
  }
  throw error;
}
