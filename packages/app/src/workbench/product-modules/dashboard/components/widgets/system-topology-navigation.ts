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
  if (destination === 'routing') {
    return workspaceProjectRoutes.models(projectSlug, {
      search: new URLSearchParams({ panel: 'routing' }),
    });
  }
  // The Providers inventory lives under the Models page.
  if (destination === 'providers') {
    return workspaceProjectRoutes.models(projectSlug);
  }
  return workspaceProjectRoutes[destination](projectSlug);
}
