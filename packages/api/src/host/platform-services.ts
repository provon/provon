import type {
  AuthEmailDeliveryAdapter,
  AuthEmailOptions,
} from '@provon/auth/email-tokens/delivery';
import { createDrizzleBackedAuthEmailTokenService } from '../bindings/auth-email-tokens.js';
import { AuthService } from '../auth/service.js';
import { createAuthHandle, createAuthWorkspaceSessionProvider } from '../auth/handle.js';
import { createDesktopSessionIssuer } from '../auth/desktop-session.js';
import { createDrizzleAuthIdentityStore } from '@provon/meta-store/auth/auth-identity-store';
import type { AuthHandle } from '../auth/types.js';
import { createWorkspaceSessionHandle } from '../auth/workspace-session-provider.js';
import type { WorkspaceSessionProvider } from '../auth/workspace-session-provider.js';
import type { PlatformServicesOptions } from './types.js';
import { WorkspaceSummaryService } from '../workspace/service.js';
import { OrganizationManagementService } from '../organizations/service.js';
import { ProjectApiKeyService } from '../api-keys/service.js';
import { ProjectConnectorsService } from '../connectors/service.js';
import { ProjectSettingsService } from '../projects/service.js';
import { GitHubRepositoryService } from '../github/repositories.js';
import { ProjectConnectorAuthorizationService } from '../connectors/authorization-service.js';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createApiEmailDelivery } from '../email/delivery.js';
import { createAuthEmailRenderer } from '../email/templates.js';
import type { GatewayUsageLimitStore } from '@provon/gateway/usage/limits';
import type { GatewayProviderKeyManagementStore } from '@provon/gateway/providers/keys';
import { GatewaySettingsService } from '../gateway/settings/service.js';
import type { AccountSettingsStore } from '@provon/auth/users/account-settings';
import type { AuthRateLimiter } from '../auth/rate-limit.js';
import type { OperationPolicy, WorkspaceLifecycleHooks } from '../session/operation-policy.js';
import { UserAccessTokenService } from '../auth/user-access-tokens/service.js';

export interface PlatformServices {
  authHandle: AuthHandle;
  workspaceSessionProvider: WorkspaceSessionProvider;
  userAccessTokens: UserAccessTokenService;
  workspace: WorkspaceSummaryService;
  auth: AuthService;
  accountSettings: AccountSettingsStore;
  organizationManagement: OrganizationManagementService;
  projectApiKeys: ProjectApiKeyService;
  projectConnectors: ProjectConnectorsService;
  projectSettings: ProjectSettingsService;
  gateway: GatewaySettingsService;
  connectorAuthorization: ProjectConnectorAuthorizationService;
  connectorStateSecret: string;
  github: GitHubRepositoryService;
  authRateLimiter?: AuthRateLimiter;
}

export interface PlatformServiceRuntime {
  gatewayUsageLimitStore?: GatewayUsageLimitStore;
  gatewayProviderKeyManager?: GatewayProviderKeyManagementStore;
  authEmailDelivery?: AuthEmailDeliveryAdapter;
  authRateLimiter?: AuthRateLimiter;
  operationPolicy?: OperationPolicy;
  workspaceLifecycleHooks?: WorkspaceLifecycleHooks;
}

export function createPlatformServices(
  options: PlatformServicesOptions,
  runtime: PlatformServiceRuntime,
): PlatformServices {
  const metaDb = options.metaDatabase.drizzle;
  const db = options.metaDatabase.sql;
  const analysisStores = options.adapters.createPlatformStores({
    metaDb,
    metaSql: db,
  });
  const workspace = new WorkspaceSummaryService(
    analysisStores.workspaceStore,
    analysisStores.projectApiKeyStore,
    runtime.operationPolicy,
    runtime.workspaceLifecycleHooks,
  );
  const auth = new AuthService({
    userStore: analysisStores.userStore,
    emailTokens: createDrizzleBackedAuthEmailTokenService({
      metaDb: metaDb as MetaDb,
      sql: db,
      userStore: analysisStores.userStore,
      getOptions: () => createAuthEmailOptions(options.env, runtime.authEmailDelivery),
    }),
  });
  const organizationManagement = new OrganizationManagementService({
    organizationSettingsStore: analysisStores.organizationSettingsStore,
    operationPolicy: runtime.operationPolicy,
    emailDelivery:
      runtime.authEmailDelivery ??
      createApiEmailDelivery(options.env.PROVON_AUTH_EMAIL_WEBHOOK_URL),
    ...(options.env.PROVON_APP_URL ? { appUrl: options.env.PROVON_APP_URL } : {}),
  });
  const gatewayUsageLimitStore =
    runtime.gatewayUsageLimitStore ??
    options.adapters.createGatewayUsageLimitStore?.({
      metaDb,
    });
  const projectApiKeys = new ProjectApiKeyService({
    apiKeyStore: analysisStores.projectApiKeyStore,
    ...(gatewayUsageLimitStore ? { usageLimitStore: gatewayUsageLimitStore } : {}),
  });
  const authIdentityStore = createDrizzleAuthIdentityStore({ db: metaDb as MetaDb });
  const userAccessTokens = new UserAccessTokenService({
    store: analysisStores.userDelegatedAccessStore,
    desktopHandoff: {
      loadUser: (userId) => authIdentityStore.findUserById(userId),
      sessionIssuer: createDesktopSessionIssuer({
        secret: options.authSecret,
        env: options.env,
      }),
    },
  });
  const projectConnectors = new ProjectConnectorsService({
    projectConnectorsStore: analysisStores.projectConnectorsStore,
    credentialSecretKey: options.authSecret,
  });
  const projectSettings = new ProjectSettingsService(analysisStores.projectSettingsStore);
  const gateway = new GatewaySettingsService({
    store: analysisStores.gatewaySettingsStore,
    credentialSecretKey: options.authSecret,
    ...(runtime.gatewayProviderKeyManager
      ? {
          providerKeyManager: runtime.gatewayProviderKeyManager,
        }
      : options.adapters.createGatewayProviderKeyManager
        ? {
            providerKeyManager: options.adapters.createGatewayProviderKeyManager({
              metaDb,
            }),
          }
        : {}),
    ...(options.gatewayBaseUrlPolicy ? { baseUrlPolicy: options.gatewayBaseUrlPolicy } : {}),
    ...(options.gatewayProviderRegistry
      ? { providerRegistry: options.gatewayProviderRegistry }
      : {}),
  });
  const authOptions = {
    metaDatabase: options.metaDatabase,
    secret: options.authSecret,
    env: options.env,
  };
  const workspaceSessionProvider =
    options.workspaceSessionProvider ?? createAuthWorkspaceSessionProvider(authOptions);
  const authHandle = options.workspaceSessionProvider
    ? createWorkspaceSessionHandle(workspaceSessionProvider)
    : createAuthHandle({
        ...authOptions,
        ...(runtime.authRateLimiter ? { authRateLimiter: runtime.authRateLimiter } : {}),
      }).handle;

  const github = new GitHubRepositoryService({
    projectConnectorsStore: analysisStores.projectConnectorsStore,
    credentialSecretKey: options.authSecret,
  });
  const connectorAuthorization = new ProjectConnectorAuthorizationService({
    projectConnectorsStore: analysisStores.projectConnectorsStore,
    credentialSecretKey: options.authSecret,
    env: options.env,
  });

  return {
    authHandle,
    workspaceSessionProvider,
    userAccessTokens,
    workspace,
    auth,
    accountSettings: analysisStores.accountSettingsStore,
    organizationManagement,
    projectApiKeys,
    projectConnectors,
    projectSettings,
    gateway,
    connectorAuthorization,
    connectorStateSecret: options.authSecret,
    github,
    ...(runtime.authRateLimiter ? { authRateLimiter: runtime.authRateLimiter } : {}),
  };
}

function createAuthEmailOptions(
  env: Record<string, string | undefined>,
  delivery?: AuthEmailDeliveryAdapter,
): AuthEmailOptions {
  return {
    delivery: delivery ?? createApiEmailDelivery(env.PROVON_AUTH_EMAIL_WEBHOOK_URL),
    appUrl: env.PROVON_APP_URL,
    renderer: createAuthEmailRenderer(env.PROVON_SITE_URL),
  };
}
