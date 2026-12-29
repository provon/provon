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
  if (destination === 'traces') {
    throw new Error('The traces topology node opens the Sessions drawer');
  }
  if (destination === 'routing') {
    return workspaceProjectRoutes.models(projectSlug, {
      search: new URLSearchParams({ panel: 'routing' }),
    });
  }
  // Provider connections live in Settings → Models.
  if (destination === 'providers') {
    return workspaceProjectRoutes.models(projectSlug);
  }
  // The guardrail topology node opens the unified Rules settings section.
  if (destination === 'guardrails') {
    return workspaceProjectRoutes.rules(projectSlug);
  }
  return workspaceProjectRoutes[destination](projectSlug);
}
