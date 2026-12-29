import type { ApiClient } from '$lib/api/client';
import {
  getMcpGatewaySettings,
  listMcpCredentials,
  listMcpPolicies,
  listMcpServers,
  listMcpTools,
  listProjectMcpTools,
} from '$lib/api/mcp';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpDetailData } from './components/mcp-detail-data';
import { mcpBuiltInDefinition, mcpBuiltInOwnsTool } from './mcp-view-model';

export type McpPanelProject = {
  id: string;
  slug: string;
  name: string;
  role: string;
};

export interface McpPanelData {
  projectSlug: string;
  project: McpPanelProject;
  servers: McpServerRecord[];
  tools: McpCatalogToolView[];
  gatewaySettings: McpGatewaySettings;
  policies: { items: McpAccessPolicy[]; error: string | null };
}

export async function loadMcpPanelData(
  client: ApiClient,
  project: McpPanelProject,
): Promise<McpPanelData> {
  // Access rules power the list's allow-rule coverage and attention state. A
  // failed read must not hide servers or tools, so it degrades to an empty set
  // with an error the panel can surface where it matters.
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

  return {
    projectSlug: project.slug,
    project,
    servers,
    tools,
    gatewaySettings,
    policies: accessRules,
  };
}

/** Load one built-in or connected MCP for the in-Settings detail drill-in. */
export async function loadMcpDetailData(
  client: ApiClient,
  project: McpPanelProject,
  mcpId: string,
): Promise<McpDetailData | null> {
  const builtIn = mcpBuiltInDefinition(mcpId);
  if (builtIn) {
    const [catalogTools, policies] = await Promise.all([
      listProjectMcpTools(client),
      listMcpPolicies(client),
    ]);
    return {
      kind: 'built_in',
      projectSlug: project.slug,
      project,
      mcp: builtIn,
      tools: catalogTools.filter((tool) => mcpBuiltInOwnsTool(builtIn, tool)),
      policies,
    };
  }

  const servers = await listMcpServers(client);
  const server = servers.find((candidate) => candidate.id === mcpId);
  if (!server) return null;

  const [credentials, tools, policies] = await Promise.all([
    listMcpCredentials(client, server.id),
    listMcpTools(client, server.id),
    listMcpPolicies(client),
  ]);

  return {
    kind: 'connection',
    projectSlug: project.slug,
    project,
    server,
    credentials,
    tools,
    policies,
  };
}
