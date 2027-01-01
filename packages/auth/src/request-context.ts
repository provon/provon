import type { WorkspaceAccessContext } from '@provon/auth/access/workspace-context';

/**
 * Reach of an API-key credential. Organization keys act on every project in
 * the owning organization; project keys are restricted to one project.
 */
export type ApiKeyScopeContext =
  | {
      type: 'organization';
      orgId: string;
    }
  | {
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

/** Organization-scoped request identity without a project target. */
export interface OrganizationRequestContext {
  organizationId: string;
  actor: ActorContext;
}

export interface RequestContext extends OrganizationRequestContext {
  projectId: string;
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
