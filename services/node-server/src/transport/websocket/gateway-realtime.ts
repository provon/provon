import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { GatewayServiceRoutesOptions } from '@provon/api/gateway/proxy/service-routes';
import { prepareGatewayRealtimeConnectionsForRequest } from '@provon/api/gateway/runtime/realtime';
import { GatewayRealtimeError } from '@provon/gateway/request/realtime';
import type { GatewayPreparedRealtimeConnection } from '@provon/gateway/request/realtime';

type GatewayRealtimeRoutes = Pick<
  GatewayServiceRoutesOptions,
  | 'upstreamResolver'
  | 'providerRegistry'
  | 'projectRuntimeResolver'
  | 'routingResolver'
  | 'baseUrlPolicy'
  | 'modelCreditReservationDeps'
>;

export interface GatewayRealtimeDependencies {
  readonly routes?: GatewayRealtimeRoutes;
  readonly authResolver?: AuthResolver;
}

export interface GatewayRealtimeUpgradeHandler {
  handle(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  close(): Promise<void>;
  /** Force-drops only this handler's own clients when the shutdown deadline lapses. */
  terminate(): void;
}

export function createGatewayRealtimeUpgradeHandler(
  dependencies: GatewayRealtimeDependencies,
): GatewayRealtimeUpgradeHandler {
  const server = new WebSocketServer({ noServer: true });
  return {
    handle(request, socket, head) {
      if (!isGatewayRealtimeUpgrade(request)) return false;
      void handleRealtimeUpgrade(dependencies, server, request, socket, head).catch((error) => {
        console.error('[gateway-realtime] upgrade failed', error);
        socket.destroy(error instanceof Error ? error : undefined);
      });
      return true;
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
    terminate() {
      for (const client of server.clients) safeClose(client, 1001, 'server shutting down');
      void new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

async function handleRealtimeUpgrade(
  dependencies: GatewayRealtimeDependencies,
  server: WebSocketServer,
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<void> {
  if (!dependencies.routes) {
    writeUpgradeResponse(
      socket,
      jsonErrorResponse(501, 'GATEWAY_UNAVAILABLE', 'Gateway is not configured.'),
    );
    return;
  }

  const runtimeRequest = requestFromIncomingMessage(request);
  const result = await prepareGatewayRealtimeConnectionsForRequest({
    opts: dependencies.routes,
    authResolver: dependencies.authResolver ?? defaultAuthResolver(),
    path: gatewayUnifiedPath(runtimeRequest.url),
    request: runtimeRequest,
  });
  if (result instanceof Response) {
    await writeUpgradeResponse(socket, result);
    return;
  }

  try {
    server.handleUpgrade(request, socket, head, (client) => {
      server.emit('connection', client, request);
      void connectAndBridge(client, result.connections, result.finishRequest);
    });
  } catch (error) {
    await result.finishRequest?.('platform_error').catch(() => undefined);
    throw error;
  }
}

async function connectAndBridge(
  client: WebSocket,
  connections: readonly GatewayPreparedRealtimeConnection[],
  finishRequest?: (outcome: 'completed' | 'platform_error') => Promise<void>,
): Promise<void> {
  const pendingClientMessages: Array<{ data: RawData; isBinary: boolean }> = [];
  const bufferClientMessage = (data: RawData, isBinary: boolean) => {
    pendingClientMessages.push({ data, isBinary });
  };
  client.on('message', bufferClientMessage);

  let upstream: WebSocket | undefined;
  try {
    upstream = await connectUpstream(connections);
    client.off('message', bufferClientMessage);
    bridgeNodeWebSockets(client, upstream);
    for (const message of pendingClientMessages) {
      if (upstream.readyState !== WebSocket.OPEN) break;
      upstream.send(message.data, { binary: message.isBinary });
    }
    await finishRequest?.('completed');
  } catch (error) {
    if (upstream) safeClose(upstream, 1011, 'upstream realtime connection failed');
    await finishRequest?.(
      error instanceof GatewayRealtimeError ? 'completed' : 'platform_error',
    ).catch(() => undefined);
    client.off('message', bufferClientMessage);
    sendRealtimeError(client, error instanceof Error ? error.message : String(error));
    safeClose(client, 1011, 'upstream realtime connection failed');
  }
}

async function connectUpstream(
  connections: readonly GatewayPreparedRealtimeConnection[],
): Promise<WebSocket> {
  let lastError: unknown = null;
  for (const connection of connections) {
    try {
      return await openUpstreamWebSocket(connection);
    } catch (error) {
      lastError = error;
    }
  }
  throw new GatewayRealtimeError(
    'REALTIME_UPSTREAM_CONNECTION_FAILED',
    lastError instanceof Error
      ? lastError.message
      : 'Realtime upstream WebSocket connection failed',
    502,
  );
}

function openUpstreamWebSocket(connection: GatewayPreparedRealtimeConnection): Promise<WebSocket> {
  const upstream = new WebSocket(connection.websocketUrl, {
    headers: headersObject(connection.headers),
    perMessageDeflate: false,
    handshakeTimeout: connection.attempt.upstream.timeoutMs ?? 30_000,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      upstream.off('open', onOpen);
      upstream.off('error', onError);
      upstream.off('close', onCloseBeforeOpen);
      if (error) reject(error);
      else resolve(upstream);
    };
    const onOpen = () => finish();
    const onError = (error: Error) => finish(error);
    const onCloseBeforeOpen = (code: number, reason: Buffer) =>
      finish(new Error(`Realtime upstream closed during handshake (${code} ${reason.toString()})`));
    upstream.once('open', onOpen);
    upstream.once('error', onError);
    upstream.once('close', onCloseBeforeOpen);
  });
}

function bridgeNodeWebSockets(client: WebSocket, upstream: WebSocket): void {
  let closed = false;
  const closeBoth = (code?: number, reason?: Buffer | string) => {
    if (closed) return;
    closed = true;
    safeClose(client, code, reason);
    safeClose(upstream, code, reason);
  };

  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
  });
  upstream.on('message', (data, isBinary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
  });
  client.on('close', (code, reason) => closeBoth(code, reason));
  upstream.on('close', (code, reason) => closeBoth(code, reason));
  client.on('error', () => closeBoth(1011, 'client websocket error'));
  upstream.on('error', () => closeBoth(1011, 'upstream websocket error'));
}

function safeClose(socket: WebSocket, code?: number, reason?: Buffer | string): void {
  if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) return;
  const reasonText = Buffer.isBuffer(reason) ? reason.toString() : reason;
  try {
    socket.close(code, reasonText);
  } catch {
    socket.terminate();
  }
}

function sendRealtimeError(socket: WebSocket, message: string): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({
      type: 'error',
      error: {
        type: 'upstream_connection_error',
        message,
      },
    }),
  );
}

async function writeUpgradeResponse(socket: Duplex, response: Response): Promise<void> {
  const body = new Uint8Array(await response.arrayBuffer());
  const headers = new Headers(response.headers);
  headers.set('content-length', String(body.byteLength));
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  const statusText = response.statusText || defaultStatusText(response.status);
  const head = [`HTTP/1.1 ${response.status} ${statusText}`];
  for (const [key, value] of headers.entries()) head.push(`${key}: ${value}`);
  socket.write(`${head.join('\r\n')}\r\n\r\n`);
  socket.write(body);
  socket.destroy();
}

function jsonErrorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message, details: {} } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function requestFromIncomingMessage(request: IncomingMessage): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return new Request(requestUrl(request), {
    method: request.method ?? 'GET',
    headers,
  });
}

function requestUrl(request: IncomingMessage): string {
  const host = request.headers.host ?? 'localhost';
  const proto = firstHeaderValue(request.headers['x-forwarded-proto']) ?? 'http';
  return new URL(request.url ?? '/', `${proto}://${host}`).toString();
}

function firstHeaderValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function isGatewayRealtimeUpgrade(request: IncomingMessage): boolean {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
  const upgrade = firstHeaderValue(request.headers.upgrade)?.toLowerCase();
  return isGatewayRealtimePath(pathname) && upgrade === 'websocket';
}

function gatewayUnifiedPath(requestUrl: string): string {
  const pathname = new URL(requestUrl).pathname;
  const prefix = ['/gateway/v1', '/v1'].find(
    (candidate) => pathname === candidate || pathname.startsWith(`${candidate}/`),
  );
  const path = prefix ? pathname.slice(prefix.length) : '';
  return path.startsWith('/') ? path : `/${path}`;
}

function isGatewayRealtimePath(pathname: string): boolean {
  return pathname === '/gateway/v1/realtime' || pathname === '/v1/realtime';
}

function headersObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of headers.entries()) out[key] = value;
  return out;
}

function defaultStatusText(status: number): string {
  switch (status) {
    case 400:
      return 'Bad Request';
    case 401:
      return 'Unauthorized';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not Found';
    case 426:
      return 'Upgrade Required';
    case 500:
      return 'Internal Server Error';
    case 501:
      return 'Not Implemented';
    case 502:
      return 'Bad Gateway';
    case 503:
      return 'Service Unavailable';
    default:
      return 'Error';
  }
}
