import { browser } from '$app/environment';
import { goto, invalidate } from '$app/navigation';
import { page } from '$app/stores';
import { workbenchHostCapabilities } from '$workbench/host';
import { derived, get, writable } from 'svelte/store';
import type {
  CreatedOrganizationInvitation,
  CreatedProjectApiKey,
  MembershipRole,
  WorkspaceOrganization,
} from '@provon/api/workbench/api-types';
import { ApiError } from '$lib/api/errors';
import { ApiClient } from '$lib/api/client';
import { authPageHref, shouldExposeCallbackUrl } from '$lib/auth/auth-page-url';
import {
  createOrganization as createOrganizationRequest,
  createOrganizationInvitation as createOrganizationInvitationRequest,
} from '$lib/api/organizations';
import { createProject as createProjectRequest } from '$lib/api/projects';
import { defaultProjectRoute } from '$lib/workspace/project-routes';
import { WORKSPACE_DATA_DEPENDENCY } from '$lib/workspace/workspace-summary';

/**
 * Root-scoped client for workspace mutations. Built locally rather than
 * imported from `$lib/api/browser-client`, because that module reads the
 * active project from this store and importing it here would be circular.
 */
const rootClient = new ApiClient({ scope: 'root' });

export interface Organization {
  id: string;
  slug: string;
  name: string;
  kind: WorkspaceOrganization['kind'];
  role?: MembershipRole;
}

export interface Project {
  id: string;
  slug: string;
  organizationId: string;
  name: string;
  description: string;
  activatedAt: number | null;
  role?: MembershipRole;
}

export interface WorkspaceSelection {
  organizationId: string;
  projectId: string;
}

export type CreateOrganizationInput = {
  name: string;
};

export type CreateProjectInput = {
  organizationId: string;
  name: string;
  description?: string;
};

export type CreateOrganizationInvitationInput = {
  organizationId: string;
  email: string;
  role: MembershipRole;
};

const ACTIVE_ORG_STORAGE_KEY = 'provon.workspace.activeOrgId';
const ACTIVE_PROJECT_STORAGE_KEY = 'provon.workspace.activeProjectId';
export { ApiError, isUnauthorizedError } from '$lib/api/errors';

export function signInHref(callbackUrl?: string): string {
  if (!workbenchHostCapabilities.authentication) return '/';
  const nextUrl =
    callbackUrl ?? (browser ? `${window.location.pathname}${window.location.search}` : '/');
  return authPageHref({
    callbackUrl: nextUrl,
    includeCallbackUrl: shouldExposeCallbackUrl(nextUrl),
  });
}

export const organizations = writable<Organization[]>([]);
export const projects = writable<Project[]>([]);
export const workspaceLoaded = writable(false);

function projectsForOrg(currentProjects: Project[], orgId: string): Project[] {
  return currentProjects.filter((project) => project.organizationId === orgId);
}

function normaliseOrgId(candidate: string | null, currentOrgs: Organization[]): string {
  if (currentOrgs.length === 0) return '';
  if (!candidate) return currentOrgs[0].id;
  return (
    currentOrgs.find((org) => org.id === candidate || org.slug === candidate)?.id ??
    currentOrgs[0].id
  );
}

function normaliseProjectId(
  candidate: string | null,
  currentProjects: Project[],
  orgId: string,
): string {
  const orgProjects = projectsForOrg(currentProjects, orgId);
  if (orgProjects.length === 0) return '';
  if (!candidate) return orgProjects[0].id;
  return (
    orgProjects.find((project) => project.id === candidate || project.slug === candidate)?.id ??
    orgProjects[0].id
  );
}

function readStoredValue(key: string): string | null {
  if (!browser) return null;
  return window.localStorage.getItem(key);
}

function writeStoredValue(key: string, value: string | null | undefined): void {
  if (!browser) return;
  if (value && value.length > 0) {
    window.localStorage.setItem(key, value);
  } else {
    window.localStorage.removeItem(key);
  }
}

/** Cache for fallback before the route params are available during hydration. */
const projectIdCache = writable('');
export const activeOrgId = writable('');

/**
 * Active project id. Project-scoped routes use `/projects/:projectId/...` as
 * the source of truth; the cache writable serves as a fallback before the page
 * store has hydrated.
 */
export const activeProjectId = derived(
  [page, projectIdCache, projects],
  ([$page, $cache, $projects]) => {
    const fromRoute =
      ($page?.params as Record<string, string | undefined> | undefined)?.projectId ?? '';
    const routeProject = $projects.find(
      (project) => project.slug === fromRoute || project.id === fromRoute,
    );
    return routeProject?.id ?? $cache;
  },
);

export const activeOrganization = derived(
  [activeOrgId, organizations],
  ([$activeOrgId, $organizations]) => {
    return $organizations.find((org) => org.id === $activeOrgId) ?? $organizations[0];
  },
);

export function isHostOrganization(org: Pick<Organization, 'kind'> | undefined): boolean {
  return org?.kind === 'host';
}

export const isHostWorkspace = derived(activeOrganization, ($activeOrganization) =>
  isHostOrganization($activeOrganization),
);

export const activeOrgProjects = derived([activeOrgId, projects], ([$activeOrgId, $projects]) =>
  projectsForOrg($projects, $activeOrgId),
);

export const activeProject = derived(
  [activeProjectId, activeOrgId, projects],
  ([$activeProjectId, $activeOrgId, $projects]) => {
    const orgProjects = projectsForOrg($projects, $activeOrgId);
    return orgProjects.find((project) => project.id === $activeProjectId) ?? orgProjects[0];
  },
);

function commitOrg(orgId: string): void {
  if (get(activeOrgId) !== orgId) {
    activeOrgId.set(orgId);
  }
  writeStoredValue(ACTIVE_ORG_STORAGE_KEY, orgId);
}

function commitProjectCache(projectId: string): void {
  if (get(projectIdCache) !== projectId) {
    projectIdCache.set(projectId);
  }
  writeStoredValue(ACTIVE_PROJECT_STORAGE_KEY, projectId);
}

async function replaceProjectInUrl(projectId: string): Promise<void> {
  if (!browser) return;
  const current = get(page);
  if (!current?.url) return;
  const url = new URL(current.url);
  const project = get(projects).find((candidate) => candidate.id === projectId);
  const routeId = project?.slug ?? projectId;
  const encodedProjectId = encodeURIComponent(routeId);
  const segments = url.pathname.split('/');
  if (segments[1] === 'projects' && segments[2]) {
    if (decodeURIComponent(segments[2]) === routeId) return;
    segments[2] = encodedProjectId;
    url.pathname =
      segments[3] === 'dashboard' ? `/projects/${encodedProjectId}/dashboard` : segments.join('/');
    if (segments[3] === 'dashboard') url.hash = '';
  } else {
    url.pathname = project ? defaultProjectRoute(project) : `/projects/${encodedProjectId}`;
  }
  await goto(`${url.pathname}${url.search}${url.hash}`, {
    replaceState: true,
    noScroll: true,
    keepFocus: true,
  });
}

function reconcileSelection(): void {
  const currentOrganizations = get(organizations);
  const orgCandidate = get(activeOrgId) || readStoredValue(ACTIVE_ORG_STORAGE_KEY);
  const nextOrgId = normaliseOrgId(orgCandidate, currentOrganizations);
  commitOrg(nextOrgId);

  const projectCandidate = get(activeProjectId) || readStoredValue(ACTIVE_PROJECT_STORAGE_KEY);
  const nextProjectId = normaliseProjectId(projectCandidate, get(projects), nextOrgId);
  commitProjectCache(nextProjectId);
}

export function setWorkspace(nextOrganizations: Organization[], nextProjects: Project[]): void {
  organizations.set(nextOrganizations);
  projects.set(nextProjects);
  reconcileSelection();
  workspaceLoaded.set(true);
}

/**
 * Read the persisted org/project selection from localStorage and seed the
 * cache stores. Must be called explicitly from `+layout.svelte` onMount —
 * never at module load time so SSR isn't accidentally affected.
 */
export function bootstrapStoredSelection(): void {
  if (!browser) return;
  const storedOrgId = readStoredValue(ACTIVE_ORG_STORAGE_KEY);
  const storedProjectId = readStoredValue(ACTIVE_PROJECT_STORAGE_KEY);
  const nextOrgId = normaliseOrgId(storedOrgId, get(organizations));
  const nextProjectId = normaliseProjectId(storedProjectId, get(projects), nextOrgId);
  commitOrg(nextOrgId);
  commitProjectCache(nextProjectId);
}

/**
 * Switch the active project. Persists the selection to localStorage and
 * keeps the `/projects/:projectId/...` route segment in sync via SvelteKit's
 * goto.
 */
export async function setActiveProject(projectId: string): Promise<void> {
  const selection = resolveProjectSelection(projectId);
  commitOrg(selection.organizationId);
  commitProjectCache(selection.projectId);
  if (browser && selection.projectId) {
    await replaceProjectInUrl(selection.projectId);
  }
}

export function setActiveOrganizationContext(organizationId: string): void {
  const selection = resolveOrganizationSelection(organizationId);
  commitOrg(selection.organizationId);
  commitProjectCache(selection.projectId);
}

/** Apply a project selection without navigating; the settings overlay owns the URL. */
export function setActiveProjectContext(projectId: string): void {
  const selection = resolveProjectSelection(projectId);
  commitOrg(selection.organizationId);
  commitProjectCache(selection.projectId);
}

export async function createOrganization(
  input: CreateOrganizationInput,
  client: ApiClient = rootClient,
): Promise<Organization> {
  const organization = await createOrganizationRequest(client, input);
  organizations.update((currentOrganizations) => [...currentOrganizations, organization]);
  if (browser) await invalidate(WORKSPACE_DATA_DEPENDENCY);
  return organization;
}

function resolveProjectOrganizationId(candidate: string): string {
  const organizationId = normaliseOrgId(candidate, get(organizations));
  if (!organizationId) {
    throw new ApiError('Choose an organization before creating a project.', {
      status: 400,
      code: 'missing_organization',
    });
  }
  return organizationId;
}

export interface CreatedProject {
  project: Project;
  /** Present only when this create call issued the project's first API key. */
  apiKey: CreatedProjectApiKey | null;
}

export async function createProject(
  input: CreateProjectInput,
  client: ApiClient = rootClient,
): Promise<CreatedProject> {
  const organizationId = resolveProjectOrganizationId(input.organizationId);
  const created = await createProjectRequest(client, {
    ...input,
    organizationId,
    createDefaultApiKey: true,
  });
  const { apiKey, ...project } = created;
  projects.update((currentProjects) => [...currentProjects, project]);
  if (browser) await invalidate(WORKSPACE_DATA_DEPENDENCY);
  return { project, apiKey: apiKey ?? null };
}

export async function createOrganizationInvitation(
  input: CreateOrganizationInvitationInput,
  client: ApiClient = rootClient,
): Promise<CreatedOrganizationInvitation> {
  return createOrganizationInvitationRequest(client, input.organizationId, {
    email: input.email,
    role: input.role,
  });
}

export function resolveOrganizationSelection(orgId: string): WorkspaceSelection {
  const organizationId = normaliseOrgId(orgId, get(organizations));
  return {
    organizationId,
    projectId: normaliseProjectId(get(activeProjectId), get(projects), organizationId),
  };
}

export function resolveProjectSelection(projectId: string): WorkspaceSelection {
  const currentProjects = get(projects);
  const project = currentProjects.find(
    (candidate) => candidate.id === projectId || candidate.slug === projectId,
  );

  if (project) {
    return {
      organizationId: normaliseOrgId(project.organizationId, get(organizations)),
      projectId: project.id,
    };
  }

  const organizationId = get(activeOrgId);
  return {
    organizationId,
    projectId: normaliseProjectId(projectId, currentProjects, organizationId),
  };
}
