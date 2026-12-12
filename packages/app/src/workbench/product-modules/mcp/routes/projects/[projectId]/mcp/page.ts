import { error } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import {
  getMcpGatewaySettings,
  listMcpPolicies,
  listMcpServers,
  listProjectMcpTools,
} from '$lib/api/mcp';
import { workbenchHostCapabilities } from '$workbench/host';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ fetch, parent }) => {
  // The MCP module stays in the codebase, but hosts that ship without the
  // capability must not expose the management route even by direct URL.
  if (!workbenchHostCapabilities.mcp) throw error(404, 'Not found');

  const { projectId, projectSlug, project } = (await parent()) as {
    projectId: string;
    projectSlug: string;
    project: { id: string; name: string; role: string };
  };

  const client = new ApiClient({ fetch }).withProject(projectId);
  // Access rules power the list's allow-rule coverage and attention state. A
  // failed read must not hide servers or tools, so it degrades to an empty set
  // with an error the page can surface where it matters.
  const policies: Promise<{ items: McpAccessPolicy[]; error: string | null }> = listMcpPolicies(
    client,
  )
    .then((items) => ({ items, error: null }))
    .catch((cause: unknown) => ({
      items: [],
      error: cause instanceof Error ? cause.message : 'Could not load access rules.',
    }));
  const [servers, tools, gatewaySettings, accessRules] = await Promise.all([
    listMcpServers(client),
    listProjectMcpTools(client),
    getMcpGatewaySettings(client),
    policies,
  ]);

  return { projectSlug, project, servers, tools, gatewaySettings, policies: accessRules };
}) satisfies Load<Record<string, string>>;
