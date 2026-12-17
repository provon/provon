import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import type { OAuthGrantStore } from '@provon/auth/oauth/grant-store';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { AccountSettingsStore } from '@provon/auth/users/account-settings';
import type { UserStore } from '@provon/auth/users/user-store';
import type { DiagnosticRuleStore } from '@provon/diagnostics/rules/store';
import type { RuleStore } from '@provon/rules';
import type { FindingStore } from '@provon/diagnostics/findings/store';
import type { FindingHandoffService } from '@provon/diagnostics/work-items';
import type { FindingWorkItemStore } from '@provon/diagnostics/work-items';
import type { FindingWorkItemSyncService } from '@provon/diagnostics/work-items';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';
import type { DiagnosticBackfillStore } from '@provon/diagnostics/rules/backfills';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import type { PlaygroundStore } from '@provon/playground/playground';
import type {
  ActorWorkspaceStore,
  ProjectActivationStore,
  SystemWorkspaceCatalog,
} from '@provon/tenancy/workspace-store';
import type { OrganizationSettingsStore } from '@provon/tenancy/organization-settings';
import type { ProjectSettingsStore } from '@provon/tenancy/project-settings';
import type { ProjectDashboardStore } from '@provon/observability/dashboards/store';
import type { GatewayModelClient } from './gateway-model-client.js';
import type { MetaDatabase } from './meta-database.js';
import type { FindingChangeObserver } from '@provon/meta-store/findings/finding-change-observer';

export interface PlatformStoreFactoryInput {
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
}

export interface PlatformStores {
  userStore: UserStore;
  workspaceStore: ActorWorkspaceStore;
  accountSettingsStore: AccountSettingsStore;
  projectApiKeyStore: ProjectApiKeyStore;
  userDelegatedAccessStore: OAuthGrantStore;
  organizationSettingsStore: OrganizationSettingsStore;
  projectConnectorsStore: ProjectConnectorsStore;
  projectSettingsStore: ProjectSettingsStore;
  gatewaySettingsStore: GatewaySettingsStore;
}

export interface AnalysisStoreFactoryInput {
  metaDb: MetaDatabase;
  traceStore?: TraceStore;
  logStore?: LogStore;
  metricStore?: MetricStore;
  summaryQueryService?: TelemetrySummaryQueryService;
  modelInvoker?: GatewayModelClient;
  /** Receives committed Finding writes for outbound notifications. */
  findingChangeObserver?: FindingChangeObserver;
}

export interface AnalysisStores {
  projectConnectorsStore?: ProjectConnectorsStore;
  diagnosticBackfillStore?: DiagnosticBackfillStore;
  findingStore?: FindingStore;
  diagnosticRuleStore?: DiagnosticRuleStore;
  ruleStore?: RuleStore;
  findingWorkItemStore?: FindingWorkItemStore;
  findingHandoffService?: FindingHandoffService;
  findingWorkItemSyncService?: FindingWorkItemSyncService;
  actorWorkspaceStore?: ActorWorkspaceStore;
  systemWorkspaceCatalog?: SystemWorkspaceCatalog;
  dashboardStore?: ProjectDashboardStore;
  projectActivationStore?: ProjectActivationStore;
  playgroundStore?: PlaygroundStore;
}

export interface StoreAssemblyAdapters {
  createPlatformStores(input: PlatformStoreFactoryInput): PlatformStores;
  createAnalysisStores(input: AnalysisStoreFactoryInput): AnalysisStores;
}
