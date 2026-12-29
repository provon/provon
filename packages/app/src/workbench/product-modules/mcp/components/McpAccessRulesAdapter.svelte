<script lang="ts">
  import McpAccessRulesSection from './McpAccessRulesSection.svelte';
  import { useMcpConnectionController } from './mcp-connection-context';
  import { mcpServerDisplayName } from '../mcp-view-model';

  const controller = useMcpConnectionController();

  let { onReload }: { onReload: () => Promise<void> } = $props();
</script>

<McpAccessRulesSection
  projectId={controller.data.project.id}
  mcpLabel={mcpServerDisplayName(controller.data.server)}
  policies={controller.data.policies}
  toolNames={controller.tools.map((tool) => tool.normalizedToolName)}
  serverId={controller.data.server.id}
  canManage={controller.canManage}
  {onReload}
/>
