import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import {
  createGatewayUsageLimitStore,
  InMemoryGatewayUsageRuntimeStateStore,
  type GatewayUsageRuntimeStateStore,
} from '@provon/gateway/usage/limits';
import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import { DrizzleProjectApiKeyAuthResolver } from '@provon/meta-store/auth/project-api-key-auth-resolver';
import {
  DrizzleUserAccessSessionUserResolver,
  DrizzleUserAccessTokenResolver,
} from '@provon/meta-store/auth/user-access-token-resolver';
import { createUserDelegatedAccessStore } from '@provon/meta-store/auth/user-delegated-access-store';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { createDrizzleProjectApiKeyStore } from '@provon/meta-store/auth/project-api-key-store';
import {
  createDrizzleGatewayCapabilityMatrixResolver,
  createDrizzleGatewayProviderKeyManagementStore,
} from '@provon/meta-store/gateway/provider-key-store';
import { createDrizzleGatewaySettingsStore } from '@provon/meta-store/gateway/settings-store';
import { createDrizzleGatewayUsagePolicyStore } from '@provon/meta-store/gateway/usage-limit-store';
import { createDrizzleProjectConnectorsStore } from '@provon/meta-store/connectors/store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createDrizzleModelPricingStore } from '@provon/meta-store/model-pricing/model-pricing-store';
import { DrizzlePlaygroundStore } from '@provon/meta-store/playground/playground-store';
import { DrizzleTaskStore } from '@provon/meta-store/tasks/task-store';
import { createDrizzleAccountSettingsStore } from '@provon/meta-store/users/account-settings';
import { createDrizzleUserStore } from '@provon/meta-store/users/user-store';
import type { RuleStore } from '@provon/rules';
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import { DrizzleFindingStore } from '@provon/meta-store/findings/finding-store';
import { DrizzleFindingWorkItemStore } from '@provon/meta-store/findings/finding-work-item-store';
import { DrizzleCheckBackfillStore } from '@provon/meta-store/findings/backfill-store';
import { createDrizzleOrganizationSettingsStore } from '@provon/meta-store/workspace/organization-settings';
import { createDrizzleProjectSettingsStore } from '@provon/meta-store/workspace/project-settings';
import {
  DrizzleSystemWorkspaceCatalog,
  DrizzleWorkspaceStore,
} from '@provon/meta-store/workspace/workspace-store';
import { RequestCredentialAuthResolver } from '../auth/auth-providers/credential-request-resolver.js';
import { createGatewayProjectRuntimeResolver } from '../gateway/runtime/project-resolver.js';
import { createDocumentGatewaySettingsStore } from '../gateway/settings/document-store.js';
import {
  cacheGatewayProjectRuntimeResolver,
  createGatewayRuntimeCacheScope,
  invalidateGatewayRuntimeCacheScope,
  type GatewayRuntimeCacheScope,
} from '../gateway/runtime/cache.js';
import { FindingHandoffService } from '@provon/checks/work-items';
import { FindingWorkItemSyncService } from '@provon/checks/work-items';
import { RuleBackedCheckRuleStore } from '../rules/check-rule-store-adapter.js';
import { createRuleBackedToolCheckPolicySource } from '../mcp/tool-check-settings.js';
import { createProviderModelDiscoveryAdapter } from './provider-model-discovery-adapter.js';
import { GitHubFindingWorkItemAdapter } from '../checks/issue-trackers/github.js';
import { GitLabFindingWorkItemAdapter } from '../checks/issue-trackers/gitlab.js';
import { LinearFindingWorkItemAdapter } from '../checks/issue-trackers/linear.js';
import { JiraFindingWorkItemAdapter } from '../checks/issue-trackers/jira.js';
import type { ApiAssemblyAdapters } from '../host-adapters/assembly-adapters.js';

export interface CreateMetaStoreApiAssemblyAdaptersOptions {
  readonly credentialSecretKey: string;
  readonly environment?: Record<string, string | undefined>;
  readonly fetch?: typeof fetch;
  readonly allowPrivateIntegrationUrls?: boolean;
  readonly createObservabilityServices: ApiAssemblyAdapters['createObservabilityServices'];
  readonly createIngestQueue?: ApiAssemblyAdapters['createIngestQueue'];
  readonly createTraceSummaryMaterializationQueue?: ApiAssemblyAdapters['createTraceSummaryMaterializationQueue'];
  readonly createGatewayProjectRuntimeResolver?: ApiAssemblyAdapters['createGatewayProjectRuntimeResolver'];
  readonly gatewayProviderRegistry?: GatewayProviderManifestRegistry;
  readonly gatewayBaseUrlPolicy?: GatewayBaseUrlPolicy;
  readonly gatewayUsageRuntimeState?: GatewayUsageRuntimeStateStore;
  /** Neutral usage hook supplied by the deployment for request lifecycle events. */
  readonly gatewayModelUsageHook?: GatewayModelUsageHook;
}

export function createMetaStoreApiAssemblyAdapters(
  options: CreateMetaStoreApiAssemblyAdaptersOptions,
): ApiAssemblyAdapters {
  const gatewayUsageRuntimeState =
    options.gatewayUsageRuntimeState ?? new InMemoryGatewayUsageRuntimeStateStore();
  const scopes = new WeakMap<object, GatewayRuntimeCacheScope>();
  const ruleStores = new WeakMap<MetaDb, DrizzleRuleStore>();
  const userAccessTokenResolvers = new WeakMap<object, DrizzleUserAccessTokenResolver>();
  const userAccessTokenResolver = (
    metaDb: MetaDb,
    metaSql: SqlExecutor,
  ): DrizzleUserAccessTokenResolver => {
    let resolver = userAccessTokenResolvers.get(metaDb);
    if (!resolver) {
      resolver = new DrizzleUserAccessTokenResolver(
        metaDb,
        createUserDelegatedAccessStore({ db: metaSql }),
      );
      userAccessTokenResolvers.set(metaDb, resolver);
    }
    return resolver;
  };
  const cacheScopeFor = (db: unknown): GatewayRuntimeCacheScope => {
    if (typeof db !== 'object' || db === null)
      throw new Error('Gateway metadata database must be an object');
    let scope = scopes.get(db);
    if (!scope) {
      scope = createGatewayRuntimeCacheScope();
      scopes.set(db, scope);
    }
    return scope;
  };
  const ruleStoreFor = (db: MetaDb): DrizzleRuleStore => {
    let store = ruleStores.get(db);
    if (!store) {
      store = new DrizzleRuleStore(db);
      ruleStores.set(db, store);
    }
    return store;
  };
  /** Rule store whose enforcement writes invalidate the gateway runtime memo. */
  const invalidatingRuleStoreFor = (db: MetaDb): RuleStore => {
    const store = ruleStoreFor(db);
    const invalidate = () => invalidateGatewayRuntimeCacheScope(cacheScopeFor(db));
    return {
      listRules: (projectId, filter) => store.listRules(projectId, filter),
      getRule: (projectId, ruleId) => store.getRule(projectId, ruleId),
      getRuleByKey: (projectId, owner, ruleKey) => store.getRuleByKey(projectId, owner, ruleKey),
      ensureRules: (projectId, rules) => store.ensureRules(projectId, rules),
      updateRule: async (projectId, ruleId, rule, options) => {
        const result = await store.updateRule(projectId, ruleId, rule, options);
        if (result) invalidate();
        return result;
      },
      listFamilySettings: (projectId) => store.listFamilySettings(projectId),
      getFamilySettings: (projectId, owner) => store.getFamilySettings(projectId, owner),
      putFamilySettings: async (projectId, owner, settings) => {
        const result = await store.putFamilySettings(projectId, owner, settings);
        invalidate();
        return result;
      },
      ensureFamilySettings: (projectId, settings) =>
        store.ensureFamilySettings(projectId, settings),
    };
  };
  const invalidateAfterWrite =
    <Input, Output>(db: unknown, write: (input: Input) => Promise<Output>) =>
    async (input: Input): Promise<Output> => {
      const result = await write(input);
      invalidateGatewayRuntimeCacheScope(cacheScopeFor(db));
      return result;
    };
  return {
    createAuthResolver: ({ metaDb, metaSql }) => {
      return new RequestCredentialAuthResolver(
        new DrizzleProjectApiKeyAuthResolver(metaDb as MetaDb),
        userAccessTokenResolver(metaDb as MetaDb, metaSql),
      );
    },
    createUserAccessSessionResolver: ({ metaDb, metaSql }) =>
      new DrizzleUserAccessSessionUserResolver(userAccessTokenResolver(metaDb as MetaDb, metaSql)),
    createPlatformStores: ({ metaDb, metaSql }) => {
      const rawGatewaySettingsStore = createDrizzleGatewaySettingsStore({
        db: metaDb as MetaDb,
      });
      // Assembly mapping: the persistence adapter stores raw config JSON; the
      // API layer composes and normalizes the gateway + guardrails document.
      const gatewaySettingsStore = createDocumentGatewaySettingsStore(
        rawGatewaySettingsStore,
        options.gatewayProviderRegistry,
      );
      return {
        userStore: createDrizzleUserStore({ db: metaDb as MetaDb }),
        workspaceStore: new DrizzleWorkspaceStore(metaDb as MetaDb),
        accountSettingsStore: createDrizzleAccountSettingsStore({ db: metaDb as MetaDb }),
        projectApiKeyStore: createDrizzleProjectApiKeyStore(metaDb as MetaDb),
        userDelegatedAccessStore: createUserDelegatedAccessStore({ db: metaSql }),
        organizationSettingsStore: createDrizzleOrganizationSettingsStore({ db: metaSql }),
        projectConnectorsStore: createDrizzleProjectConnectorsStore({ db: metaDb as MetaDb }),
        projectSettingsStore: createDrizzleProjectSettingsStore({ db: metaDb as MetaDb }),
        gatewaySettingsStore: {
          ...gatewaySettingsStore,
          upsert: invalidateAfterWrite(metaDb, gatewaySettingsStore.upsert),
          delete: invalidateAfterWrite(metaDb, gatewaySettingsStore.delete),
        },
      };
    },
    createAnalysisStores: (input) => {
      const { metaDb } = input;
      const ruleStore = ruleStoreFor(metaDb as MetaDb);
      const checkRuleStore = new RuleBackedCheckRuleStore(ruleStore);
      const findingStore = new DrizzleFindingStore(metaDb as MetaDb, input.findingChangeObserver);
      const findingWorkItemStore = new DrizzleFindingWorkItemStore(metaDb as MetaDb);
      const checkBackfillStore = new DrizzleCheckBackfillStore(metaDb as MetaDb);
      const projectConnectorsStore = createDrizzleProjectConnectorsStore({
        db: metaDb as MetaDb,
      });
      const workItemAdapterOptions = {
        projectConnectorsStore,
        credentialSecretKey: options.credentialSecretKey,
        ...(options.environment ? { env: options.environment } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.allowPrivateIntegrationUrls ? { allowPrivateBaseUrls: true } : {}),
      };
      const findingWorkItemAdapters = [
        new GitHubFindingWorkItemAdapter(workItemAdapterOptions),
        new GitLabFindingWorkItemAdapter(workItemAdapterOptions),
        new LinearFindingWorkItemAdapter(workItemAdapterOptions),
        new JiraFindingWorkItemAdapter(workItemAdapterOptions),
      ] as const;
      const findingHandoffService = new FindingHandoffService(
        findingStore,
        findingWorkItemStore,
        findingWorkItemAdapters,
      );
      const findingWorkItemSyncService = new FindingWorkItemSyncService(
        findingStore,
        findingWorkItemStore,
        findingWorkItemAdapters,
      );

      return {
        projectConnectorsStore,
        findingStore,
        findingWorkItemStore,
        checkBackfillStore,
        checkRuleStore,
        ruleStore: invalidatingRuleStoreFor(metaDb as MetaDb),
        findingHandoffService,
        findingWorkItemSyncService,
        actorWorkspaceStore: new DrizzleWorkspaceStore(metaDb as MetaDb),
        systemWorkspaceCatalog: new DrizzleSystemWorkspaceCatalog(metaDb as MetaDb),
        playgroundStore: new DrizzlePlaygroundStore(metaDb as MetaDb),
        taskStore: new DrizzleTaskStore(metaDb as MetaDb),
      };
    },
    createObservabilityServices: options.createObservabilityServices,
    ...(options.createIngestQueue ? { createIngestQueue: options.createIngestQueue } : {}),
    ...(options.createTraceSummaryMaterializationQueue
      ? {
          createTraceSummaryMaterializationQueue: options.createTraceSummaryMaterializationQueue,
        }
      : {}),
    createGatewayProjectRuntimeResolver:
      options.createGatewayProjectRuntimeResolver ??
      (({ metaDb }) =>
        cacheGatewayProjectRuntimeResolver(
          createGatewayProjectRuntimeResolver({
            db: metaDb as MetaDb,
            ruleStore: ruleStoreFor(metaDb as MetaDb),
            ...(options.gatewayProviderRegistry
              ? { providerRegistry: options.gatewayProviderRegistry }
              : {}),
          }),
          { cacheScope: cacheScopeFor(metaDb) },
        )),
    createGatewayCapabilityMatrixResolver: ({ metaDb }) =>
      createDrizzleGatewayCapabilityMatrixResolver({
        db: metaDb as MetaDb,
        ...(options.gatewayProviderRegistry
          ? { manifests: options.gatewayProviderRegistry.manifests }
          : {}),
      }),
    createGatewayProviderKeyManager: ({ metaDb }) => {
      const store = createDrizzleGatewayProviderKeyManagementStore({
        db: metaDb as MetaDb,
        credentialSecretKey: options.credentialSecretKey,
      });
      return {
        list: (input) => store.list(input),
        createKey: invalidateAfterWrite(metaDb, (input) => store.createKey(input)),
        updateKey: invalidateAfterWrite(metaDb, (input) => store.updateKey(input)),
        deleteKey: invalidateAfterWrite(metaDb, (input) => store.deleteKey(input)),
        createCredential: invalidateAfterWrite(metaDb, (input) => store.createCredential(input)),
        updateCredential: invalidateAfterWrite(metaDb, (input) => store.updateCredential(input)),
        upsertModelBinding: invalidateAfterWrite(metaDb, (input) =>
          store.upsertModelBinding(input),
        ),
        deleteModelBinding: invalidateAfterWrite(metaDb, (input) =>
          store.deleteModelBinding(input),
        ),
      };
    },
    createGatewayProviderModelDiscovery: createProviderModelDiscoveryAdapter({
      credentialSecretKey: options.credentialSecretKey,
      ...(options.gatewayBaseUrlPolicy
        ? { gatewayBaseUrlPolicy: options.gatewayBaseUrlPolicy }
        : {}),
    }),
    createModelPricingStore: ({ metaDb }) =>
      createDrizzleModelPricingStore({ db: metaDb as MetaDb }),
    ...(options.gatewayModelUsageHook
      ? { createGatewayModelUsageHook: () => options.gatewayModelUsageHook! }
      : {}),
    createGatewayUsageLimitStore: ({ metaDb }) => {
      const policies = createDrizzleGatewayUsagePolicyStore({ db: metaDb as MetaDb });
      return createGatewayUsageLimitStore({
        policies: {
          listPolicies: (input) => policies.listPolicies(input),
          listActivePolicies: (input) => policies.listActivePolicies(input),
          createPolicy: invalidateAfterWrite(metaDb, (input) => policies.createPolicy(input)),
          updatePolicy: invalidateAfterWrite(metaDb, (input) => policies.updatePolicy(input)),
          deletePolicy: invalidateAfterWrite(metaDb, (input) => policies.deletePolicy(input)),
        },
        runtimeState: gatewayUsageRuntimeState,
      });
    },
    createGatewayToolCheckPolicySource: ({ metaDb }) =>
      createRuleBackedToolCheckPolicySource(ruleStoreFor(metaDb as MetaDb)),
  };
}
