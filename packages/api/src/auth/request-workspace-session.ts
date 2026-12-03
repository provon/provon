import type { SessionUser } from '@provon/tenancy/session-user';

const workspaceSessionsByRequest = new WeakMap<Request, SessionUser>();

export function withRequestWorkspaceSession(request: Request, user: SessionUser): Request {
  workspaceSessionsByRequest.set(request, user);
  return request;
}

export function resolveRequestWorkspaceSession(request: Request): SessionUser | null {
  return workspaceSessionsByRequest.get(request) ?? null;
}
