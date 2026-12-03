import {
  type OrganizationKind,
  type OrganizationSummary,
  type ProjectSummary,
} from './session-user.js';

// Workspace entity ID minting (random UUIDv7 and deterministic derivation) lives in
// uuidv7-workspace-id.ts and membership-ids.ts; this module only owns name/slug/URL ID
// validation and the storage interface shape.

export class WorkspaceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceValidationError';
  }
}

export class WorkspaceUrlIdConflictError extends Error {
  constructor(message = 'URL ID is already in use') {
    super(message);
    this.name = 'WorkspaceUrlIdConflictError';
  }
}

/**
 * Raised by the store when the neutral active-project cap prevents the insert.
 * The insert itself was the authority; this class lets the HTTP layer map the
 * write failure to the neutral 403 quota response without private plan knowledge.
 */
export class ProjectCapacityLimitError extends Error {
  readonly limit: number;

  constructor(limit: number, message = 'Active project limit reached') {
    super(message);
    this.name = 'ProjectCapacityLimitError';
    this.limit = limit;
  }
}

export function sanitizeWorkspaceName(name: unknown, fieldName: string): string {
  if (typeof name !== 'string') {
    throw new WorkspaceValidationError(`${fieldName} is required`);
  }

  const trimmed = name.trim();
  if (!trimmed) {
    throw new WorkspaceValidationError(`${fieldName} is required`);
  }

  return trimmed;
}

export function sanitizeOptionalText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function slugifyWorkspaceName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/['\u2019]s\b/g, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug || 'workspace';
}

export function sanitizeWorkspaceUrlId(value: unknown, fieldName = 'URL ID'): string {
  if (typeof value !== 'string') {
    throw new WorkspaceValidationError(`${fieldName} is required`);
  }

  const normalized = value.trim().toLowerCase();
  if (normalized.length < 2 || normalized.length > 63) {
    throw new WorkspaceValidationError(`${fieldName} must be between 2 and 63 characters`);
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    throw new WorkspaceValidationError(
      `${fieldName} may contain lowercase letters, numbers, and single hyphens`,
    );
  }
  return normalized;
}

export type { OrganizationKind };

export type WorkspaceOrganization = Omit<OrganizationSummary, 'projects'>;

export interface WorkspaceProject extends ProjectSummary {
  organizationId: string;
  description: string;
}

export interface CreateOrganizationInput {
  actorUserId: string;
  name: string;
}

export interface CreateProjectInput {
  actorUserId: string;
  organizationId: string;
  name: string;
  description?: string;
  /**
   * Neutral active-project cap supplied by an injected policy. `undefined` keeps
   * community behavior (no cap); `null` explicitly means unlimited. The store
   * enforces the cap inside the conditional insert, so the count and insert are
   * serialized by one database transaction rather than checked separately.
   */
  maxActiveProjects?: number | null;
}

export interface SystemProject {
  id: string;
  slug: string;
  organizationId: string;
  name: string;
  description: string;
  activatedAt: number | null;
}

export type SystemOrganization = Omit<WorkspaceOrganization, 'role'>;

export interface ProjectOrganizationResolver {
  resolveOrganizationId(projectId: string): Promise<string>;
}

export interface SystemWorkspaceCatalog extends ProjectOrganizationResolver {
  listOrganizations(): Promise<SystemOrganization[]>;
  listProjects(organizationId?: string): Promise<SystemProject[]>;
  getOrganization(organizationId: string): Promise<SystemOrganization | null>;
  getProject(projectId: string): Promise<SystemProject | null>;
}

export interface ProjectActivationStore {
  markProjectActivated(input: { projectId: string; activatedAt: number }): Promise<void>;
}

/**
 * Skips repeat activation marks after the first success per process. Activation
 * is a one-way transition and the underlying write already matches only
 * unactivated rows, but hot ingest still issued one no-op UPDATE per flush
 * group; the set collapses those to a single write per process. A failed mark
 * is not remembered, so a transient error still retries on the next call.
 */
export function memoizeProjectActivation(store: ProjectActivationStore): ProjectActivationStore {
  const activatedProjects = new Set<string>();
  return {
    async markProjectActivated(input: { projectId: string; activatedAt: number }): Promise<void> {
      if (activatedProjects.has(input.projectId)) return;
      await store.markProjectActivated(input);
      activatedProjects.add(input.projectId);
    },
  };
}

export interface ActorWorkspaceStore {
  listOrganizations(actorUserId: string): Promise<WorkspaceOrganization[]>;
  listProjects(actorUserId: string, organizationId?: string): Promise<WorkspaceProject[]>;
  createOrganization(input: CreateOrganizationInput): Promise<WorkspaceOrganization>;
  createProject(input: CreateProjectInput): Promise<WorkspaceProject>;
}

export class WorkspaceNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceNotFoundError';
  }
}
