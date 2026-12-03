import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

export type SystemTopologyDestination =
  | 'providers'
  | 'guardrails'
  | 'traces'
  | 'findings'
  | 'mcp'
  | 'routing';

export function systemTopologyHref(
  projectSlug: string,
  destination: SystemTopologyDestination,
): string {
  return destination === 'routing'
    ? workspaceProjectRoutes.providers(projectSlug, {
        search: new URLSearchParams({ panel: 'routing' }),
      })
    : workspaceProjectRoutes[destination](projectSlug);
}
