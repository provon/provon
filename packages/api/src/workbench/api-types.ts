/**
 * Request and response types for the `/v1` endpoints the workbench UI calls.
 *
 * `packages/app` imports this as `@provon/api/workbench/api-types`, so both
 * sides compile against the same declarations and a mismatch is a build error
 * rather than a runtime surprise.
 *
 * `workbench/` is named for the consumer, not for a resource, because these
 * types span every resource: roughly a third each describe organizations and
 * projects, and the rest cover API keys, account settings and workspace setup.
 * The UI imports them as one set — its API client pulls in about thirty in a
 * single statement — so they are kept together rather than scattered across the
 * resource directories that happen to produce them.
 *
 * Compare `host-adapters/`, which declares what this API needs *from* infrastructure.
 * This is the opposite edge: what the API hands *to* its caller.
 *
 * Note that this is not the type file for `workspace/`. That directory serves
 * the `/v1/workspace*` endpoints and uses only a handful of these types.
 *
 * Types only — no runtime code, no imports from resource modules.
 */
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';

export type { ApiKeyScope };
export type { ConnectedAgentDevice } from '@provon/auth/credentials/project-api-key-store';
import type { MembershipRole } from '@provon/auth/access/roles';
import type { OrganizationKind } from '@provon/tenancy/workspace-store';
import type {
  OrganizationSummary,
  ProjectSummary,
  SessionUser as TenancySessionUser,
} from '@provon/tenancy/session-user';
import type {
  GatewayUsagePolicy,
  GatewayUsagePolicyUsageSummary,
} from '@provon/gateway/usage/limits';
import type { GatewaySettingsRecord as GatewaySliceSettingsRecord } from '@provon/gateway/settings/schema';
import type { GatewaySettingsDocument } from '../gateway/settings/document.js';

export type {
  ProjectConnectorConfig,
  ProjectConnectorKind,
  ProjectConnectorRecord,
} from '@provon/connectors/types';
export type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
export type { MembershipRole } from '@provon/auth/access/roles';
export type { GatewayIntegrationConfig } from '@provon/gateway/settings/schema';
/**
 * The gateway settings document as served to the Workbench composes the
 * gateway slice with the guardrails capability slice in one JSON object. The
 * canonical shape and normalization live with the composition boundary.
 */
export type { GatewaySettingsDocument };
export type GatewaySettingsRecord = Omit<GatewaySliceSettingsRecord, 'config'> & {
  config: GatewaySettingsDocument;
};
export type {
  GatewayUsagePolicy,
  GatewayUsagePolicyUsageSummary,
  GatewayUsageWindowPolicy,
} from '@provon/gateway/usage/limits';
export type { AuthProviderSummary } from '../auth/types.js';

export type SessionProject = ProjectSummary;
export type SessionOrganization = OrganizationSummary;
export type SessionUser = TenancySessionUser;

export interface WorkspaceOrganization {
  id: string;
  slug: string;
  name: string;
  kind: OrganizationKind;
  role: MembershipRole;
}

export interface WorkspaceProject {
  id: string;
  slug: string;
  organizationId: string;
  name: string;
  description: string;
  activatedAt: number | null;
  role: MembershipRole;
}

export interface CreatedWorkspaceProject extends WorkspaceProject {
  // Present only when this request asked for and created the project's first API key.
  apiKey?: CreatedProjectApiKey;
}

export interface WorkspaceSummary {
  organizations: WorkspaceOrganization[];
  projects: WorkspaceProject[];
}

export interface ProvisionedWorkspaceProject extends WorkspaceProject {
  // Present only when this request just created the project's first API key.
  apiKey?: CreatedProjectApiKey;
}

export interface InitialWorkspaceDefaults {
  organizationName: string;
  organizationNamePlaceholder: string;
  projectNamePlaceholder: string;
}

export interface InitialWorkspaceSetupInput {
  organizationName?: string;
  projectName?: string;
}

export interface InitialWorkspaceResult {
  organizationId: string;
  projectId: string;
  // Present only when this call just created the project's first API key.
  apiKey?: CreatedProjectApiKey;
}

export interface AccountSettings {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  emailVerified: number | null;
  hasPassword: boolean;
  linkedProviders: string[];
}

export interface OrganizationMember {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: MembershipRole;
  createdAt?: number;
  isCurrentUser: boolean;
  capabilities: {
    assignableRoles: MembershipRole[];
    canRemove: boolean;
  };
}

export interface OrganizationInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: MembershipRole;
  invitedByUserId: string | null;
  invitedByEmail: string | null;
  acceptedByUserId: string | null;
  expiresAt: number;
  acceptedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
  updatedAt: number;
  capabilities: {
    canRevoke: boolean;
  };
}

export interface OrganizationSettings {
  id: string;
  slug: string;
  name: string;
  role: MembershipRole;
  members: OrganizationMember[];
  /** Neutral host-configured capacity; absent/null means unlimited. */
  memberLimit?: number | null;
  invitations: OrganizationInvitation[];
  capabilities: {
    canUpdateProfile: boolean;
    canInviteMembers: boolean;
    assignableInvitationRoles: MembershipRole[];
  };
}

export interface ProjectApiKey {
  id: string;
  organizationId: string;
  scope: ApiKeyScope;
  /** Set only for `scope = 'project'` keys. */
  projectId: string | null;
  capabilities: readonly ApiKeyCapability[];
  maskedSecretKey: string;
  name: string | null;
  createdByUserId: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface ProjectApiKeyUsagePolicyView {
  policy: GatewayUsagePolicy;
  usage: GatewayUsagePolicyUsageSummary;
}

export interface ProjectApiKeyView extends ProjectApiKey {
  createdBy: {
    userId: string;
    email: string;
    name: string | null;
  } | null;
  usagePolicies: ProjectApiKeyUsagePolicyView[];
}

export interface ProjectApiKeysView {
  organization: {
    id: string;
    name: string;
    role: MembershipRole;
  };
  apiKeys: ProjectApiKeyView[];
}

export interface ProjectSetupStatus {
  maskedApiKey: string;
  gateway: GatewaySettingsRecord | null;
}

export interface ProjectMember {
  projectMembershipId: string | null;
  organizationMembershipId: string;
  userId: string;
  email: string;
  name: string | null;
  organizationRole: MembershipRole;
  overrideRole: MembershipRole | null;
  effectiveRole: MembershipRole;
  isCurrentUser: boolean;
  capabilities: {
    assignableOverrideRoles: MembershipRole[];
    canClearOverride: boolean;
  };
}

export interface ProjectSettings {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  description: string;
  role: MembershipRole;
  members: ProjectMember[];
  capabilities: {
    canUpdateProject: boolean;
    canDeleteProject: boolean;
    canManageAccess: boolean;
  };
}

export type UpdatedOrganization = Pick<OrganizationSettings, 'id' | 'slug' | 'name'>;

export type UpdatedProject = Pick<
  ProjectSettings,
  'id' | 'organizationId' | 'slug' | 'name' | 'description'
>;

export interface CreatedProjectApiKey extends ProjectApiKey {
  secretKey: string;
}

export type CreatedOrganizationInvitation = Omit<OrganizationInvitation, 'capabilities'>;
