import { WORKSPACE_SESSION_PATH, isAuthBackendRoute } from '@provon/auth/paths';

export function isApiOwnedPathname(pathname: string): boolean {
  return (
    pathname === '/healthz' ||
    pathname === '/v1' ||
    pathname.startsWith('/v1/') ||
    pathname === '/gateway/v1' ||
    pathname.startsWith('/gateway/v1/') ||
    pathname === '/mcp/v1' ||
    pathname.startsWith('/mcp/v1/') ||
    isAuthBackendRoute(pathname) ||
    pathname === WORKSPACE_SESSION_PATH
  );
}
