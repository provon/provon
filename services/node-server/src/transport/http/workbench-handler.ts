import type { IncomingMessage, ServerResponse } from 'node:http';
import { isApiOwnedPathname } from '@provon/api/http/api-owned-path';
import {
  WORKBENCH_API_FETCH_PROPERTY,
  type WorkbenchApiFetchBinding,
} from '@provon/api/auth/workbench-bridge';

export type BackendNodeHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  next: (error?: unknown) => void,
) => void | Promise<void>;

export interface WorkbenchHandlerModule {
  handler: BackendNodeHandler;
}

export type WorkbenchHandlerLoader = () => Promise<WorkbenchHandlerModule>;

export function isIncomingApiOwnedRequest(request: IncomingMessage): boolean {
  const pathname = request.url ? new URL(request.url, 'http://localhost').pathname : '/';
  return isApiOwnedPathname(pathname);
}

export function attachWorkbenchRuntime(
  request: IncomingMessage,
  runtime: WorkbenchApiFetchBinding,
): void {
  (
    request as IncomingMessage & {
      [WORKBENCH_API_FETCH_PROPERTY]?: WorkbenchApiFetchBinding;
    }
  )[WORKBENCH_API_FETCH_PROPERTY] = runtime;
}

export function handleWorkbenchRequest(
  handler: BackendNodeHandler,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!request.headers['x-forwarded-proto']) {
    request.headers['x-forwarded-proto'] = 'http';
  }
  if (!request.headers['x-forwarded-host'] && request.headers.host) {
    request.headers['x-forwarded-host'] = request.headers.host;
  }

  return new Promise((resolveRequest, reject) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolveRequest();
    };

    response.once('finish', () => finish());
    response.once('close', () => finish());
    Promise.resolve(
      handler(request, response, (error?: unknown) => {
        if (error) {
          finish(error);
          return;
        }
        if (!response.writableEnded) {
          response.statusCode = 404;
          response.end('Not found');
        }
        finish();
      }),
    ).catch(finish);
  });
}

export function writeServerError(response: ServerResponse, error: unknown): void {
  console.error('[node-server] request failed', error);
  if (response.headersSent) {
    response.destroy(error instanceof Error ? error : undefined);
    return;
  }

  response.statusCode = 500;
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      error: {
        code: 'INTERNAL',
        message: 'Internal Server Error',
        details: {},
      },
    }),
  );
}
