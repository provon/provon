import type { ApiDeploymentFactory } from '@provon/api/deployments/route-modules';
import type { ServerConfigOverrides } from './config/options.js';
import type { WorkbenchHandlerLoader } from './transport/http/workbench-handler.js';

export interface NodeServerProductModules {
  readonly organizationManagement: boolean;
  readonly apiAppFactory: ApiDeploymentFactory;
}

export interface StartServerOptions extends ServerConfigOverrides {
  /** Runtime label reported by API metadata, supplied by the deployable entrypoint. */
  deploymentTarget: string;
  /** Entry-point-selected product modules and HTTP routes. */
  productModules: NodeServerProductModules;
  /** Host-owned Workbench handler. Omit it for an API-only development server. */
  workbenchHandler?: WorkbenchHandlerLoader;
}

export interface StartedServer {
  readonly url: string;
  readonly port: number;
  readonly dbUrl: string;
  readonly meteringDbUrl: string;
  close(): Promise<void>;
  /**
   * Best-effort teardown of only this process's owned inbound sockets,
   * WebSocket clients and background task controllers. Invoked by the bootstrap
   * when the graceful close deadline lapses or a second shutdown signal arrives;
   * it must never call `process.exit` itself.
   */
  forceShutdown?: () => void;
}
