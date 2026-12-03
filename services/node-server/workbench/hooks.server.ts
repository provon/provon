import { env } from '$env/dynamic/private';
import type { Handle, HandleFetch, HandleServerError, RequestEvent } from '@sveltejs/kit';
import { ApiError } from '$lib/api/errors';
import {
  bridgeWorkbenchApiRequest,
  handleWorkbenchRequest,
  workbenchApiFetchBindingFromPlatform,
  type WorkbenchBridgeEvent,
  type WorkbenchApiBridgeOptions,
} from '@provon/api/auth/workbench-bridge';

export const handle: Handle = ({ event, resolve }) => {
  const bridgeEvent = toBridgeEvent(event);
  return handleWorkbenchRequest(bridgeEvent, () => resolve(event), bridgeOptions(event));
};

export const handleFetch: HandleFetch = ({ event, request, fetch }) =>
  bridgeWorkbenchApiRequest(toBridgeEvent(event), request, bridgeOptions(event), fetch);

export const handleError: HandleServerError = ({ error, event, status, message }) => {
  console.error(
    '[node-workbench] server error',
    {
      method: event.request.method,
      pathname: event.url.pathname,
      routeId: event.route.id,
      status,
      message,
      ...apiErrorLogFields(error),
    },
    error,
  );
  return { message };
};

function bridgeOptions(event: RequestEvent): WorkbenchApiBridgeOptions {
  const apiOrigin = env.PROVON_API_ORIGIN;
  return {
    ...(apiOrigin ? { apiOrigin } : {}),
    ...(apiOrigin ? {} : { apiFetch: workbenchApiFetchBindingFromPlatform(event.platform) }),
  };
}

function toBridgeEvent(event: RequestEvent): WorkbenchBridgeEvent {
  return {
    url: event.url,
    request: event.request,
    locals: event.locals,
    cookies: {
      set: (name, value, options) => event.cookies.set(name, value, options),
    },
  };
}

function apiErrorLogFields(error: unknown): Record<string, unknown> {
  if (!(error instanceof ApiError)) return {};
  return {
    apiStatus: error.status,
    apiCode: error.code,
    apiServerMessage: error.serverMessage,
  };
}
