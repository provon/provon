import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import type { OAuthGrantStore } from '@provon/auth/oauth/grant-store';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { AccountSettingsStore } from '@provon/auth/users/account-settings';
import type { UserStore } from '@provon/auth/users/user-store';
import type { CheckRuleStore } from '@provon/checks/rules/store';
import type { RuleStore } from '@provon/rules';
import type { FindingStore } from '@provon/checks/findings/store';
import type { FindingHandoffService } from '@provon/checks/work-items';
import type { FindingWorkItemStore } from '@provon/checks/work-items';
import type { FindingWorkItemSyncService } from '@provon/checks/work-items';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';
import type { CheckBackfillStore } from '@provon/checks/rules/backfills';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { TelemetrySummaryQueryService } from '@provon/observability/trace-summary/query-service';
import type { TraceStore } from '@provon/observability/trace/store';
import type { PlaygroundStore } from '@provon/playground/playground';
import type { AgentTaskStore } from '@provon/tasks/tasks';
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
  checkBackfillStore?: CheckBackfillStore;
  findingStore?: FindingStore;
  checkRuleStore?: CheckRuleStore;
  ruleStore?: RuleStore;
  findingWorkItemStore?: FindingWorkItemStore;
  findingHandoffService?: FindingHandoffService;
  findingWorkItemSyncService?: FindingWorkItemSyncService;
  actorWorkspaceStore?: ActorWorkspaceStore;
  systemWorkspaceCatalog?: SystemWorkspaceCatalog;
  dashboardStore?: ProjectDashboardStore;
  projectActivationStore?: ProjectActivationStore;
  playgroundStore?: PlaygroundStore;
  taskStore?: AgentTaskStore;
}

export interface StoreAssemblyAdapters {
  createPlatformStores(input: PlatformStoreFactoryInput): PlatformStores;
  createAnalysisStores(input: AnalysisStoreFactoryInput): AnalysisStores;
}
