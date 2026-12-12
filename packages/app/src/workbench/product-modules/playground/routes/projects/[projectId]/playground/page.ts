import { ApiClient } from '$lib/api/client';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import { listPlaygroundTools } from '$lib/api/playground';
import { getMcpGatewaySettings, listProjectMcpTools } from '$lib/api/mcp';
import { workbenchHostCapabilities } from '$workbench/host';
import type { Load } from '@sveltejs/kit';

/**
 * The Playground entry point: a fresh chat comparison, never a saved canvas.
 * Hand-offs from other surfaces (MCP detail) arrive as query parameters that
 * preselect a model, tools, and a sample prompt for the first message.
 */
export const load = (async ({ parent, fetch, url }) => {
  const { projectId, projectSlug } = (await parent()) as {
    projectId: string;
    projectSlug: string;
  };
  const client = new ApiClient({ fetch }).withProject(projectId);
  const mcpExposed = Boolean(workbenchHostCapabilities.mcp);
  const [modelManifest, mcpCatalog, gatewaySettings, tools] = await Promise.all([
    getGatewayModelSelectionManifest(client, {
      endpoint: 'chat-completions',
      features: ['streaming'],
    }).catch(() => null),
    // The MCP management plane is unavailable on hosts that hide the capability;
    // do not even issue the reads in that case.
    mcpExposed ? listProjectMcpTools(client).catch(() => []) : Promise.resolve([]),
    mcpExposed ? getMcpGatewaySettings(client).catch(() => null) : Promise.resolve(null),
    listPlaygroundTools(client).catch(() => ({ tools: [] })),
  ]);

  return {
    projectId,
    projectSlug,
    modelOptions: modelManifest?.options ?? [],
    // Distinguishes "no provider connected" from "provider connected but no
    // runnable/streaming model selected" for the empty-state call to action.
    connectedProviderCount:
      modelManifest?.providers.filter((provider) => provider.status === 'ready').length ?? 0,
    tools: tools.tools,
    catalog: mcpCatalog,
    gatewayEnabled: gatewaySettings?.enabled ?? true,
    prefillModel: url.searchParams.get('model'),
    prefillTools: mcpExposed
      ? (url.searchParams.get('tools') ?? '')
          .split(',')
          .map((tool) => tool.trim())
          .filter(Boolean)
      : [],
    prefillPrompt: url.searchParams.get('prompt'),
    // The comparison canvas owns its own horizontal/vertical scroll regions, so
    // it must stay inside the shell's viewport instead of growing the page.
    scrollMode: 'contained' as const,
  };
}) satisfies Load;
