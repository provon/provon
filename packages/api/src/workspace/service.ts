import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import type { ActorWorkspaceStore } from '@provon/tenancy/workspace-store';
import {
  allowAllOperationPolicy,
  noopWorkspaceLifecycleHooks,
  type OperationPolicy,
  type WorkspaceLifecycleHooks,
} from '../session/operation-policy.js';
import type {
  InitialWorkspaceDefaults,
  InitialWorkspaceResult,
  InitialWorkspaceSetupInput,
} from '../workbench/api-types.js';

export interface InitialWorkspaceIdentity {
  userId: string;
  email?: string | null;
  name?: string | null;
}

export interface EnsureInitialWorkspaceInput
  extends InitialWorkspaceIdentity, InitialWorkspaceSetupInput {}

export class WorkspaceSummaryService {
  private readonly operationPolicy: OperationPolicy;
  private readonly lifecycleHooks: WorkspaceLifecycleHooks;

  constructor(
    private readonly workspaceStore: ActorWorkspaceStore,
    private readonly projectApiKeyStore: ProjectApiKeyStore,
    operationPolicy?: OperationPolicy,
    lifecycleHooks?: WorkspaceLifecycleHooks,
  ) {
    this.operationPolicy = operationPolicy ?? allowAllOperationPolicy;
    this.lifecycleHooks = lifecycleHooks ?? noopWorkspaceLifecycleHooks;
  }

  async getWorkspaceSummary(userId: string) {
    const [organizations, projects] = await Promise.all([
      this.workspaceStore.listOrganizations(userId),
      this.workspaceStore.listProjects(userId),
    ]);
    return { organizations, projects };
  }

  getInitialWorkspaceDefaults(input: InitialWorkspaceIdentity): InitialWorkspaceDefaults {
    const organizationName = initialWorkspaceName(input);
    return {
      organizationName,
      organizationNamePlaceholder: organizationName,
      projectNamePlaceholder: initialProjectName(input),
    };
  }

  async ensureInitialWorkspace(
    input: EnsureInitialWorkspaceInput,
  ): Promise<InitialWorkspaceResult> {
    const projects = await this.workspaceStore.listProjects(input.userId);
    const firstProject = projects[0];
    if (firstProject) {
      return {
        organizationId: firstProject.organizationId,
        projectId: firstProject.id,
      };
    }

    const defaults = this.getInitialWorkspaceDefaults(input);
    const organizations = await this.workspaceStore.listOrganizations(input.userId);
    const ownedOrganization = organizations.find((organization) => organization.role === 'OWNER');
    let organization = ownedOrganization;
    if (!organization) {
      await this.operationPolicy.assertCreateOrganization({
        sponsorOrganizationId: '',
        subject: { organizationCount: organizations.length },
      });
      organization = await this.workspaceStore.createOrganization({
        actorUserId: input.userId,
        name: workspaceNameOverride(input.organizationName, defaults.organizationName),
      });
      await this.notify('onOrganizationCreated', {
        organizationId: organization.id,
        actorUserId: input.userId,
      });
    }
    const currentOrganizationProjects = ownedOrganization
      ? projects.filter((project) => project.organizationId === organization.id).length
      : 0;
    const decision = await this.operationPolicy.assertCreateProject({
      organizationId: organization.id,
      subject: { projectCount: currentOrganizationProjects },
    });
    const project = await this.workspaceStore.createProject({
      actorUserId: input.userId,
      organizationId: organization.id,
      name: workspaceNameOverride(input.projectName, defaults.projectNamePlaceholder),
      description: 'Initial workspace project',
      maxActiveProjects: decision?.maxActiveProjects,
    });
    await this.notify('onProjectCreated', {
      organizationId: organization.id,
      projectId: project.id,
      actorUserId: input.userId,
    });
    // Provision a default key up front so the workbench can surface it once,
    // mirroring providers (e.g. OpenRouter) that hand new workspaces a ready-to-use key.
    const apiKey = await this.projectApiKeyStore.create({
      organizationId: organization.id,
      scope: 'org',
      projectId: null,
      createdByUserId: input.userId,
      name: 'Default API key',
    });

    return { organizationId: organization.id, projectId: project.id, apiKey };
  }

  private async notify<K extends 'onOrganizationCreated' | 'onProjectCreated'>(
    hook: K,
    event: Parameters<NonNullable<WorkspaceLifecycleHooks[K]>>[0],
  ): Promise<void> {
    const handler = this.lifecycleHooks[hook];
    if (!handler) return;
    try {
      await handler(event as never);
    } catch {
      // Retryable commercial bootstrap failure after the public row exists;
      // repeated initialization requests and later commercial reads converge.
    }
  }
}

function initialWorkspaceName(input: EnsureInitialWorkspaceInput): string {
  const displayName = input.name?.trim();
  if (displayName) return `${displayName}'s workspace`;

  const emailName = input.email?.split('@', 1)[0]?.trim();
  return emailName ? `${emailName}'s workspace` : 'My workspace';
}

function initialProjectName(input: EnsureInitialWorkspaceInput): string {
  const displayName = input.name?.trim();
  if (displayName) return `${displayName}'s project`;

  const emailName = input.email?.split('@', 1)[0]?.trim();
  return emailName ? `${emailName}'s project` : 'My project';
}

function workspaceNameOverride(value: string | undefined, fallback: string): string {
  return value?.trim() || fallback;
}
