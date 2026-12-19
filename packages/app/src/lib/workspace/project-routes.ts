export type ProjectRoutePath =
  | '/api-keys'
  | '/dashboard'
  | `/dashboard/${string}`
  | '/findings'
  | `/findings/${string}`
  | '/memories'
  | `/memories/${string}`
  | '/rules'
  | '/mcp'
  | `/mcp/${string}`
  | '/traces'
  | '/playground'
  | '/playground/decisions'
  | `/providers/${string}`
  | '/routing'
  | `/traces/${string}`
  | `/traces/${string}/spans/${string}`
  | `/conversations/${string}`
  | `/users/${string}`;

export interface ProjectRouteOptions {
  search?: URLSearchParams | string;
  hash?: string;
}

export const workspaceProjectRoutes = {
  apiKeys: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/api-keys', options),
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
  memories: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/memories', options),
  memory: (projectId: string, memoryId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/memories/${routeSegment(memoryId)}`, options),
  rules: (
    projectId: string,
    options?: ProjectRouteOptions & { family?: 'guardrails' | 'diagnostics' | 'memories' },
  ): string =>
    projectRouteInternal(projectId, '/rules', {
      ...options,
      search: mergeRulesFamilySearch(options?.search, options?.family),
    }),
  mcp: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/mcp', options),
  mcpDetail: (projectId: string, mcpId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/mcp/${routeSegment(mcpId)}`, options),
  traces: (projectId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, '/traces', options),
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
  trace: (projectId: string, traceId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/traces/${routeSegment(traceId)}`, options),
  traceSpan: (
    projectId: string,
    traceId: string,
    spanId: string,
    options?: ProjectRouteOptions,
  ): string =>
    projectRouteInternal(
      projectId,
      `/traces/${routeSegment(traceId)}/spans/${routeSegment(spanId)}`,
      options,
    ),
  /**
   * @deprecated Use trace detail with view=trajectory instead.
   * This redirect route will be removed in a future version.
   */
  conversations: (
    projectId: string,
    conversationId: string,
    options?: ProjectRouteOptions,
  ): string =>
    projectRouteInternal(projectId, `/conversations/${routeSegment(conversationId)}`, options),
  users: (projectId: string, userId: string, options?: ProjectRouteOptions): string =>
    projectRouteInternal(projectId, `/users/${routeSegment(userId)}`, options),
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
  path: `/${string}`,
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
  family: 'guardrails' | 'diagnostics' | 'memories' | undefined,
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
  return workspaceProjectRoutes.dashboard(project.slug);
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
