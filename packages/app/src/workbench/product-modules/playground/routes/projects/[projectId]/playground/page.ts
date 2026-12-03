import { ApiClient } from '$lib/api/client';
import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
import { listPlaygroundTools } from '$lib/api/playground';
import { getMcpGatewaySettings, listProjectMcpTools } from '$lib/api/mcp';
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
  const [modelManifest, mcpCatalog, gatewaySettings, tools] = await Promise.all([
    getGatewayModelSelectionManifest(client, {
      endpoint: 'chat-completions',
      features: ['streaming'],
    }).catch(() => null),
    // The MCP management plane is unavailable on some hosts; the tool picker
    // still works callable-only when these reads fail.
    listProjectMcpTools(client).catch(() => []),
    getMcpGatewaySettings(client).catch(() => null),
    listPlaygroundTools(client).catch(() => ({ tools: [] })),
  ]);

  return {
    projectId,
    projectSlug,
    modelOptions: modelManifest?.options ?? [],
    tools: tools.tools,
    catalog: mcpCatalog,
    gatewayEnabled: gatewaySettings?.enabled ?? true,
    prefillModel: url.searchParams.get('model'),
    prefillTools: (url.searchParams.get('tools') ?? '')
      .split(',')
      .map((tool) => tool.trim())
      .filter(Boolean),
    prefillPrompt: url.searchParams.get('prompt'),
    // The comparison canvas owns its own horizontal/vertical scroll regions, so
    // it must stay inside the shell's viewport instead of growing the page.
    scrollMode: 'contained' as const,
  };
}) satisfies Load;
