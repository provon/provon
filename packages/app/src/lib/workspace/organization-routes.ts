import type { WorkspaceSummary } from '@provon/api/workbench/api-types';

export interface OrganizationRouteOptions {
  search?: URLSearchParams | string;
  hash?: string;
}

/**
 * Organization settings routes. Connected agents, rules, memories, models, and
 * API keys are organization configuration: one set applies to every project in
 * the organization.
 */
export const workspaceOrganizationRoutes = {
  home: (organizationId: string, options?: OrganizationRouteOptions): string => {
    const normalizedSearch = normalizeSearch(options?.search);
    const normalizedHash = normalizeHash(options?.hash);
    return `/organizations/${encodeURIComponent(organizationId)}${normalizedSearch}${normalizedHash}`;
  },
  providers: (organizationSlug: string, options?: OrganizationRouteOptions): string =>
    organizationSettingsRoute(organizationSlug, 'providers', options),
  apiKeys: (organizationSlug: string, options?: OrganizationRouteOptions): string =>
    organizationSettingsRoute(organizationSlug, 'api-keys', options),
  memories: (organizationSlug: string, options?: OrganizationRouteOptions): string =>
    organizationSettingsRoute(organizationSlug, 'memories', options),
  models: (organizationSlug: string, options?: OrganizationRouteOptions): string =>
    organizationSettingsRoute(organizationSlug, 'models', options),
  modelsDecision: (organizationSlug: string, options?: OrganizationRouteOptions): string =>
    organizationSettingsRoute(organizationSlug, 'models', {
      ...options,
      search: mergeSearch(options?.search, 'family', 'decision'),
    }),
  rules: (
    organizationSlug: string,
    options?: OrganizationRouteOptions & { family?: 'enforce' | 'guide' | 'learn' },
  ): string =>
    organizationSettingsRoute(organizationSlug, 'rules', {
      ...options,
      search: options?.family
        ? mergeSearch(options.search, 'family', options.family)
        : options?.search,
    }),
} as const;

export function organizationSlugForProject(
  workspace: WorkspaceSummary | null | undefined,
  projectRef: string | undefined,
): string | null {
  if (!workspace || !projectRef) return null;
  const project = workspace.projects.find(
    (candidate) => candidate.id === projectRef || candidate.slug === projectRef,
  );
  if (!project) return null;
  return (
    workspace.organizations.find((organization) => organization.id === project.organizationId)
      ?.slug ?? null
  );
}

export function organizationSettingsRoute(
  organizationSlug: string,
  section: string,
  options: OrganizationRouteOptions = {},
): string {
  const normalizedSearch = normalizeSearch(options.search);
  const normalizedHash = normalizeHash(options.hash);
  return `/settings/organizations/${encodeURIComponent(organizationSlug)}/${section}${normalizedSearch}${normalizedHash}`;
}

function mergeSearch(
  search: URLSearchParams | string | undefined,
  key: string,
  value: string,
): string {
  const params = new URLSearchParams();
  if (search) {
    const raw = typeof search === 'string' ? search.replace(/^\?/, '') : search.toString();
    new URLSearchParams(raw).forEach((item, name) => params.append(name, item));
  }
  params.set(key, value);
  return params.toString();
}

function normalizeSearch(search: URLSearchParams | string | undefined): string {
  if (!search) return '';
  const value = typeof search === 'string' ? search.replace(/^\?/, '') : search.toString();
  return value ? `?${value}` : '';
}

function normalizeHash(hash: string | undefined): string {
  if (!hash) return '';
  return hash.startsWith('#') ? hash : `#${hash}`;
}
