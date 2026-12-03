import type { SessionRouteServices } from '../session/route-options.js';
import type { ProjectConnectorAuthorizationService } from './authorization-service.js';
import type { ProjectConnectorsService } from './service.js';

/**
 * Services backing the project-integration endpoints.
 *
 * Kept separate from `routes.ts` so `oauth.ts` can depend on these
 * types without importing the route module that consumes them.
 */
export interface ProjectConnectorRouteServices extends SessionRouteServices {
  projectConnectors: ProjectConnectorsService;
  connectorAuthorization: ProjectConnectorAuthorizationService;
  connectorStateSecret: string;
  env: Record<string, string | undefined>;
}
