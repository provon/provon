import { error } from '@sveltejs/kit';
import { ApiClient } from '$lib/api/client';
import {
  listMcpCredentials,
  listMcpPolicies,
  listMcpServers,
  listMcpTools,
  listProjectMcpTools,
} from '$lib/api/mcp';
import { mcpBuiltInDefinition, mcpBuiltInOwnsTool } from '../../../../../mcp-view-model';
import { workbenchHostCapabilities } from '$workbench/host';
import type { Load } from '@sveltejs/kit';

export const ssr = false;

export const load = (async ({ fetch, params, parent }) => {
  if (!workbenchHostCapabilities.mcp) throw error(404, 'Not found');

  const { projectId, projectSlug, project } = (await parent()) as {
    projectId: string;
    projectSlug: string;
    project: { id: string; name: string; role: string };
  };

  const client = new ApiClient({ fetch }).withProject(projectId);
  const builtIn = mcpBuiltInDefinition(params.mcpId);

  if (builtIn) {
    const [catalogTools, policies] = await Promise.all([
      listProjectMcpTools(client),
      listMcpPolicies(client),
    ]);
    return {
      kind: 'built_in' as const,
      projectSlug,
      project,
      mcp: builtIn,
      tools: catalogTools.filter((tool) => mcpBuiltInOwnsTool(builtIn, tool)),
      policies,
    };
  }

  const servers = await listMcpServers(client);
  const server = servers.find((candidate) => candidate.id === params.mcpId);
  if (!server) error(404, 'MCP not found');

  const [credentials, tools, policies] = await Promise.all([
    listMcpCredentials(client, server.id),
    listMcpTools(client, server.id),
    listMcpPolicies(client),
  ]);

  return {
    kind: 'connection' as const,
    projectSlug,
    project,
    server,
    credentials,
    tools,
    policies,
  };
}) satisfies Load<Record<string, string>>;
