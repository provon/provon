import { resolveAuthUiPathname } from '@provon/auth/paths';
import type { AuthProviderEnvironment } from './auth-providers/index.js';
import { normalizedWorkbenchOrigin } from './config.js';

export async function projectAuthResponseToWorkbench(
  response: Response,
  request: Request,
  env: AuthProviderEnvironment,
): Promise<Response> {
  return projectAuthResponse(response, request, env);
}

async function projectAuthResponse(
  response: Response,
  request: Request,
  env: AuthProviderEnvironment,
): Promise<Response> {
  const workbenchOrigin = normalizedWorkbenchOrigin(env);
  if (!workbenchOrigin) return response;

  const location = response.headers.get('location');
  if (location) {
    const projected = projectAuthUiUrl(location, request.url, workbenchOrigin);
    if (projected === location) return response;
    const headers = new Headers(response.headers);
    headers.set('location', projected);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  if (
    !request.headers.has('x-auth-return-redirect') ||
    !response.headers.get('content-type')?.includes('application/json')
  ) {
    return response;
  }
  const text = await response.text();
  const data = parseJsonObject(text);
  if (!data || typeof data.url !== 'string') {
    return responseWithBody(response, text);
  }

  const projected = projectAuthUiUrl(data.url, request.url, workbenchOrigin);
  if (projected === data.url) return responseWithBody(response, text);
  data.url = projected;
  return responseWithBody(response, JSON.stringify(data));
}

function projectAuthUiUrl(value: string, requestUrl: string, workbenchOrigin: string): string {
  try {
    const requestOrigin = new URL(requestUrl).origin;
    const target = new URL(value, requestOrigin);
    if (target.origin !== requestOrigin) return value;
    const mappedPathname = resolveAuthUiPathname(target.pathname);
    if (!mappedPathname) return value;
    return new URL(`${mappedPathname}${target.search}${target.hash}`, workbenchOrigin).toString();
  } catch {
    return value;
  }
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function responseWithBody(response: Response, body: string): Response {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
