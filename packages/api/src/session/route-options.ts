import type { AuthResolver } from '@provon/auth/resolver';
import type { ActorWorkspaceStore, SystemWorkspaceCatalog } from '@provon/tenancy/workspace-store';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { OperationPolicy, WorkspaceLifecycleHooks } from './operation-policy.js';

/**
 * Session plumbing shared by the signed-in resource modules.
 *
 * This module deliberately declares only the *shape* of what it needs. Each
 * resource module owns the interface for its own services (for example
 * `ProjectApiKeyRouteServices` in `api-keys/`) and composes it with
 * `SessionRouteServices`. Listing every concrete service class here would make
 * `session/` depend on every resource and reintroduce dependency cycles.
 */

export interface SessionUserResolver {
  resolve(request: Request): Promise<SessionUser | undefined>;
}

/** The minimum every session-authenticated route module needs. */
export interface SessionRouteServices {
  sessionUserResolver: SessionUserResolver;
}

/**
 * Options for route modules whose collection endpoints also accept API keys.
 *
 * `sessionServices` is generic so each resource can require exactly its own
 * service slice while still reusing `sessionUserForRequest`.
 */
export interface ActorRouteOptions<TSessionServices extends SessionRouteServices> {
  authResolver: AuthResolver;
  store: ActorWorkspaceStore;
  catalog?: SystemWorkspaceCatalog;
  sessionServices?: TSessionServices;
  organizationManagement?: boolean;
  /**
   * Neutral operation policy. When absent the community default admits every
   * create action; a private composition injects a restricting policy here.
   * Both auth paths (cookie session and API key) consult the same policy.
   */
  operationPolicy?: OperationPolicy;
  /**
   * Neutral post-create lifecycle hooks invoked after a genuine organization or
   * project row exists. Absent in the community build; private compositions
   * inject idempotent bootstrap work here.
   */
  workspaceLifecycleHooks?: WorkspaceLifecycleHooks;
}

export function requireSystemCatalog(opts: {
  catalog?: SystemWorkspaceCatalog;
}): SystemWorkspaceCatalog {
  if (!opts.catalog) throw new Error('System workspace catalog is not configured');
  return opts.catalog;
}
