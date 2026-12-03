import { error, redirect } from '@sveltejs/kit';
import type { Session } from '@provon/api/auth/types';
import type {
  SessionUser,
  WorkspaceProject,
  WorkspaceSummary,
} from '@provon/api/workbench/api-types';
import { authPageHref, shouldExposeCallbackUrl } from '$lib/auth/auth-page-url';

export interface WorkbenchPageData {
  session?: Session | null;
  workspace?: WorkspaceSummary | null;
}

/**
 * Page-level scroll mode hint returned by a page's `load` and read by ancestor
 * layouts through `$page.data`. A page that owns nested scroll regions (dense
 * consoles, split-pane detail views) declares `'contained'`; ordinary
 * content-sized pages omit it and default to `'page'`.
 */
export type ScrollMode = 'page' | 'contained';

export interface PageSessionContext {
  user: SessionUser;
}

export interface PageOrganizationContext extends PageSessionContext {
  organizationId: string;
  organizationSlug: string;
}

export interface PageProjectContext extends PageSessionContext {
  projectId: string;
  projectSlug: string;
  project: WorkspaceProject;
}

export function requirePageSession(data: WorkbenchPageData, url: URL): PageSessionContext {
  const user = data.session?.user;
  if (!user?.id) throw redirect(303, signInRedirectUrl(url));
  return { user };
}

export function requirePageOrganization(
  data: WorkbenchPageData,
  url: URL,
  routeOrganizationId: string | undefined,
): PageOrganizationContext {
  const { user } = requirePageSession(data, url);
  if (isHostWorkspaceUser(user)) {
    throw redirect(303, projectSettingsRedirectUrl(user));
  }
  if (!routeOrganizationId) error(404, 'Organization not found');
  const organization = user.organizations.find(
    (candidate) => candidate.slug === routeOrganizationId || candidate.id === routeOrganizationId,
  );
  if (!organization) error(404, 'Organization not found');
  return { user, organizationId: organization.id, organizationSlug: organization.slug };
}

export function requirePageProject(
  data: WorkbenchPageData,
  url: URL,
  routeProjectId: string | undefined,
): PageProjectContext {
  const { user } = requirePageSession(data, url);
  if (!routeProjectId) throw redirect(303, '/onboarding');
  const project = data.workspace?.projects.find(
    (candidate) => candidate.slug === routeProjectId || candidate.id === routeProjectId,
  );
  if (!project) error(404, 'Project not found');
  if (routeProjectId !== project.slug) {
    throw redirect(303, normalizedProjectUrl(url, project.slug));
  }
  return { user, projectId: project.id, projectSlug: project.slug, project };
}

export function signInRedirectUrl(url: URL): string {
  const callbackUrl = `${url.pathname}${url.search}`;
  return authPageHref({
    callbackUrl,
    includeCallbackUrl: shouldExposeCallbackUrl(callbackUrl),
  });
}

function isHostWorkspaceUser(user: SessionUser): boolean {
  return user.organizations.some((organization) => organization.kind === 'host');
}

function projectSettingsRedirectUrl(user: SessionUser): string {
  for (const organization of user.organizations) {
    const project = organization.projects[0];
    if (project) {
      return `/settings/projects/${encodeURIComponent(project.slug)}/general`;
    }
  }
  return '/';
}

function normalizedProjectUrl(url: URL, projectSlug: string): string {
  const normalizedUrl = new URL(url);
  const segments = normalizedUrl.pathname.split('/');
  segments[2] = encodeURIComponent(projectSlug);
  normalizedUrl.pathname = segments.join('/');
  return `${normalizedUrl.pathname}${normalizedUrl.search}${normalizedUrl.hash}`;
}
