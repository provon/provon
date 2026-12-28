const DEFAULT_API_ORIGIN = 'https://api.provon.dev';
const DEFAULT_OTEL_ORIGIN = 'https://otel.provon.dev/v1';

/** Strip trailing slashes and a trailing `/v1` so every endpoint derives from one origin. */
export function normalizeApiOrigin(input: string | undefined): string {
  const value = (input ?? '').trim();
  if (!value) return DEFAULT_API_ORIGIN;
  const withoutTrailing = value.replace(/\/+$/, '');
  const withoutVersion = withoutTrailing.replace(/\/v1$/, '');
  return withoutVersion || DEFAULT_API_ORIGIN;
}

/** OTLP/HTTP trace endpoint origin for an API origin. */
export function otelOrigin(apiOrigin: string): string {
  if (apiOrigin === DEFAULT_API_ORIGIN) return DEFAULT_OTEL_ORIGIN;
  return `${apiOrigin}/v1`;
}

/** Resolve an explicit OTLP origin, falling back to the API-origin derivation. */
export function resolveOtelOrigin(explicit: string | undefined, apiOrigin: string): string {
  const value = (explicit ?? '').trim().replace(/\/+$/, '');
  if (!value) return otelOrigin(apiOrigin);
  return /\/v1$/.test(value) ? value : `${value}/v1`;
}

export function guardEndpoint(apiOrigin: string): string {
  return `${apiOrigin}/v1/guard`;
}

export function projectsEndpoint(apiOrigin: string): string {
  return `${apiOrigin}/v1/projects`;
}

export function questionAskEndpoint(apiOrigin: string, projectId: string): string {
  return `${apiOrigin}/v1/projects/${encodeURIComponent(projectId)}/questions/ask`;
}

export function questionCapturedEndpoint(apiOrigin: string, projectId: string): string {
  return `${apiOrigin}/v1/projects/${encodeURIComponent(projectId)}/questions/captured`;
}

/** Workbench session link; `project` may be a project id or slug. */
export function sessionLink(workbenchUrl: string, project: string, conversationId: string): string {
  const base = workbenchUrl.replace(/\/+$/, '');
  return `${base}/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(conversationId)}`;
}
