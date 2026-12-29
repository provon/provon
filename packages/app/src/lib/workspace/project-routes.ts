export type ProjectRoutePath =
  | '/dashboard'
  | `/dashboard/${string}`
  | '/findings'
  | `/findings/${string}`
  | `/tasks/${string}`
  | '/playground'
  | '/playground/decisions'
  | `/providers/${string}`
  | '/routing';

export interface ProjectRouteOptions {
  search?: URLSearchParams | string;
  hash?: string;
}

export const workspaceProjectRoutes = {
  home: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '', options),
  /**
   * API keys are configured inside Project Settings alongside Rules and Models.
   */
  apiKeys: (projectId: string, options?: ProjectRouteOptions): string =>
    projectSettingsRouteInternal(projectId, 'api-keys', options),
  dashboard: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/dashboard', options),
  dashboardDetail: (
    projectId: string,
    dashboardId: string,
    options?: ProjectRouteOptions,
  ): string => projectRouteInternal(projectId, `/dashboard/${routeSegment(dashboardId)}`, options),
  findings: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/findings', options),
  finding: (projectId: string, findingId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/findings/${routeSegment(findingId)}`, options),
  /**
   * Memories are curated inside Project Settings alongside Rules and API keys.
   */
  memories: (projectId: string, options?: ProjectRouteOptions): string =>
    projectSettingsRouteInternal(projectId, 'memories', options),
  /**
   * Rules are configured inside Project Settings alongside Models.
   */
  rules: (
    projectId: string,
    options?: ProjectRouteOptions & { family?: 'guardrails' | 'checks' | 'memories' },
  ): string =>
    projectSettingsRouteInternal(projectId, 'rules', {
      ...options,
      search: mergeRulesFamilySearch(options?.search, options?.family),
    }),
  task: (projectId: string, taskId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/tasks/${routeSegment(taskId)}`, options),
  /**
   * MCP servers and access rules are configured inside Project Settings
   * alongside Rules, Memories, and API keys.
   */
  mcp: (projectId: string, options?: ProjectRouteOptions): string =>
    projectSettingsRouteInternal(projectId, 'mcp', options),
  playground: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/playground', options),
  playgroundDecisions: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/playground/decisions', options),
  /**
   * Models are configured inside Project Settings (the neutral model
   * connection hub shared by Guardrails, Findings and Playground).
   */
  models: (projectId: string, options?: ProjectRouteOptions): string =>
    projectSettingsRouteInternal(projectId, 'models', options),
  modelsDecision: (projectId: string, options?: ProjectRouteOptions): string =>
    projectSettingsRouteInternal(projectId, 'models', {
      ...options,
      search: mergeFamilySearch(options?.search, 'decision'),
    }),
  providerDetail: (projectId: string, provider: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/providers/${routeSegment(provider)}`, options),
} as const;

export function projectRoute(
  projectId: string,
  path: ProjectRoutePath,
  options?: ProjectRouteOptions,
): string;
export function projectRoute(
  projectId: string,
  path: `/${string}`,
  options?: ProjectRouteOptions,
): string;
export function projectRoute(
  projectId: string,
  path: `/${string}`,
  options: ProjectRouteOptions = {},
): string {
  return projectRouteInternal(projectId, path, options);
}

export function projectRouteInternal(
  projectId: string,
  path: '' | `/${string}`,
  options: ProjectRouteOptions = {},
): string {
  const normalizedSearch = normalizeSearch(options.search);
  const normalizedHash = normalizeHash(options.hash);
  return `/projects/${encodeURIComponent(projectId)}${path}${normalizedSearch}${normalizedHash}`;
}

/** Project Settings routes live outside the `/projects/:id` route prefix. */
export function projectSettingsRouteInternal(
  projectId: string,
  section: string,
  options: ProjectRouteOptions = {},
): string {
  const normalizedSearch = normalizeSearch(options.search);
  const normalizedHash = normalizeHash(options.hash);
  return `/settings/projects/${encodeURIComponent(projectId)}/${section}${normalizedSearch}${normalizedHash}`;
}

function mergeFamilySearch(
  search: URLSearchParams | string | undefined,
  family: 'chat' | 'decision',
): string {
  const params = new URLSearchParams();
  if (search) {
    const raw = typeof search === 'string' ? search.replace(/^\?/, '') : search.toString();
    new URLSearchParams(raw).forEach((value, key) => params.append(key, value));
  }
  params.set('family', family);
  return params.toString();
}

function mergeRulesFamilySearch(
  search: URLSearchParams | string | undefined,
  family: 'guardrails' | 'checks' | 'memories' | undefined,
): URLSearchParams | string | undefined {
  if (!family) return search;
  const params = new URLSearchParams();
  if (search) {
    const raw = typeof search === 'string' ? search.replace(/^\?/, '') : search.toString();
    new URLSearchParams(raw).forEach((value, key) => params.append(key, value));
  }
  params.set('family', family);
  return params.toString();
}

export function projectRouteOrFallback(
  projectId: string | null | undefined,
  path: ProjectRoutePath,
  fallback = '#',
): string {
  return projectId ? projectRoute(projectId, path) : fallback;
}

export function defaultProjectRoute(project: { slug: string }): string {
  return workspaceProjectRoutes.home(project.slug);
}

function routeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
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
