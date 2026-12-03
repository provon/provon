import type { WorkspaceAccessContext } from '@provon/auth/access/workspace-context';

export type ApiKeyScopeContext = {
  type: 'project';
  orgId: string;
  projectId: string;
};

export interface UserActorContext {
  type: 'user';
  userId: string;
  workspace: WorkspaceAccessContext;
}

export interface ApiKeyActorContext {
  type: 'api_key';
  apiKeyId: string;
  apiKeyCapabilities: readonly string[];
  apiKeyScope: ApiKeyScopeContext;
  accessState: 'active' | 'restricted';
}

export interface SystemActorContext {
  type: 'system';
}

export type ActorContext = UserActorContext | ApiKeyActorContext | SystemActorContext;

export interface RequestContext {
  organizationId: string;
  projectId: string;
  actor: ActorContext;
}

export function isApiKeyAccessRestricted(actor: ActorContext): boolean {
  return actor.type === 'api_key' && actor.accessState === 'restricted';
}

export function actorUserId(actor: ActorContext): string | null {
  return actor.type === 'user' ? actor.userId : null;
}

export function actorApiKeyId(actor: ActorContext): string | null {
  return actor.type === 'api_key' ? actor.apiKeyId : null;
}
