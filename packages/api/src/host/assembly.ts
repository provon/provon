import type { GatewayUsageLimitStore } from '@provon/gateway/usage/limits';
import type { BlobStore } from '@provon/observability/blob-store';
import type { AuthResolver } from '@provon/auth/resolver';
import type {
  ActorWorkspaceStore,
  ProjectOrganizationResolver,
  SystemWorkspaceCatalog,
} from '@provon/tenancy/workspace-store';
import type { MetaDatabaseConnection } from '../host-adapters/meta-database.js';
import type { WarehouseUsageRecorder } from '../bindings/warehouse-usage-recorder.js';
import type { MeteredUsageLedger } from '@provon/metering-store/usage/ledger';
import type { DiagnosticRuleEnqueuer } from '../diagnostics/diagnostic-rule-service.js';
import type { FindingWorkItemSyncService } from '@provon/diagnostics/work-items';
import type { IngestQueue } from '@provon/observability/ingest/queue';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import type { ObservabilityServices } from '../host-adapters/observability-adapters.js';
import { createIdentityHttpRoutes } from '../auth/routes.js';
import { createUserAccessTokenRoutes } from '../auth/user-access-tokens/routes.js';
import { createApiHostRouteModules } from './route-modules.js';
import { createApiHostResources } from './resources.js';
import { createApiAssembly, type ApiAssembly } from './assembly-core.js';
import type { CreateApiHostAssemblyOptions } from './options.js';
import type { GatewayManagementServices } from '../gateway/management-services.js';
import type { WebhookService } from '../webhooks/service.js';

export {
  createApiAssembly,
  type ApiAssembly,
  type CreateApiAssemblyOptions,
} from './assembly-core.js';

export type GatewayUsageMaintenance = Pick<GatewayUsageLimitStore, 'releaseStaleReservations'>;

export type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';
export type { CreateApiHostAssemblyOptions } from './options.js';

export interface ApiHostAssembly extends ApiAssembly {
  observability: ObservabilityServices & {
    blobStore?: BlobStore;
  };
  /** Reconciles provider work-item state with Finding remediation and verification state. */
  findingWorkItemSyncService?: FindingWorkItemSyncService;
  diagnosticRuleService?: DiagnosticRuleEnqueuer;
  /** Read-only neutral workspace projections available to host consumers. */
  workspaceReadModel?: {
    systemWorkspaceCatalog: SystemWorkspaceCatalog;
    actorWorkspaceStore: ActorWorkspaceStore;
    projectOrganizations: ProjectOrganizationResolver;
  };
  /** Neutral metadata database and usage recorder used by tests and host consumers. */
  metaDatabase?: MetaDatabaseConnection;
  usageRecorder?: WarehouseUsageRecorder;
  /** Aggregate read ledger (daily/period accumulators); only depends on the metering database. */
  usageLedger?: MeteredUsageLedger;
  /** Combined Bearer API-key and browser-cookie resolver for neutral commercial consumers. */
  authRouter?: AuthResolver;
  /** Wired ingest queue when async ingest is enabled. */
  ingestQueue?: IngestQueue;
  /** Queue for rebuilding telemetry summaries after source telemetry changes. */
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  /** Maintenance hook for releasing stale Gateway usage reservations. */
  gatewayUsageMaintenance?: GatewayUsageMaintenance;
  /** Drains due Finding webhook deliveries; consumed by the Node loop. */
  webhookDeliveryProcessor?: Pick<WebhookService, 'processDue'>;
  /** Gateway management resolvers composed for this host (project runtime, capability matrix, usage). */
  gatewayManagement: GatewayManagementServices;
}

export function createApiHostAssembly(opts: CreateApiHostAssemblyOptions): ApiHostAssembly {
  const resources = createApiHostResources(opts);
  const {
    observabilityAssembly,
    observability,
    gatewayManagement,
    analysisStores,
    diagnosticRuleService,
    configuredAuthResolver,
    platformServicesOptions,
    platformServices,
    cookieSessionAuthResolver,
    routeAuthResolver,
    workspaceReadModel,
    webhookService,
  } = resources;
  const routes = createApiHostRouteModules(opts, resources);
  const runtime = createApiAssembly({
    deploymentTarget: opts.deploymentTarget,
    ...(opts.accessContext ? { accessContext: opts.accessContext } : {}),
    ...(platformServices
      ? { workspaceSessionProvider: platformServices.workspaceSessionProvider }
      : {}),
    ...(opts.trustedBrowserOrigins ? { trustedBrowserOrigins: opts.trustedBrowserOrigins } : {}),
    version: opts.config.version,
    ...(configuredAuthResolver ? { authResolver: configuredAuthResolver } : {}),
    appFactory: opts.appFactory,
    routes,
  });
  if (platformServicesOptions && platformServices) {
    runtime.app.route(
      '/',
      createUserAccessTokenRoutes({
        service: platformServices.userAccessTokens,
        getUser: (request) =>
          cookieSessionAuthResolver?.resolveUser(request) ?? Promise.resolve(undefined),
        env: opts.env ?? {},
      }),
    );
    runtime.app.route(
      '/',
      createIdentityHttpRoutes({
        authHandle: platformServices.authHandle,
        ...(platformServices.authRateLimiter
          ? { authRateLimiter: platformServices.authRateLimiter }
          : {}),
        env: opts.env,
      }),
    );
  }

  return {
    ...runtime,
    ...(routeAuthResolver ? { authRouter: routeAuthResolver } : {}),
    observability: {
      ...observability,
      ...(opts.blobStore ? { blobStore: opts.blobStore } : {}),
    },
    ...(analysisStores.findingWorkItemSyncService
      ? { findingWorkItemSyncService: analysisStores.findingWorkItemSyncService }
      : {}),
    ...(diagnosticRuleService ? { diagnosticRuleService } : {}),
    ...(webhookService ? { webhookDeliveryProcessor: webhookService } : {}),
    ...(workspaceReadModel ? { workspaceReadModel } : {}),
    ...(platformServicesOptions?.metaDatabase
      ? { metaDatabase: platformServicesOptions.metaDatabase }
      : {}),
    ...(opts.usageRecorder ? { usageRecorder: opts.usageRecorder } : {}),
    ...(opts.usageLedger ? { usageLedger: opts.usageLedger } : {}),
    ...(observabilityAssembly.ingestQueue
      ? { ingestQueue: observabilityAssembly.ingestQueue }
      : {}),
    ...(observabilityAssembly.traceSummaryMaterializationQueue
      ? {
          traceSummaryMaterializationQueue: observabilityAssembly.traceSummaryMaterializationQueue,
        }
      : {}),
    gatewayManagement,
    ...(gatewayManagement.gatewayUsageLimitStore
      ? { gatewayUsageMaintenance: gatewayManagement.gatewayUsageLimitStore }
      : {}),
  };
}
