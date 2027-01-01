<script lang="ts">
  import { untrack } from 'svelte';
  import AgentConnectionsPanel from '$lib/desktop-agents/AgentConnectionsPanel.svelte';
  import type { AgentConnectionsBridge } from '$lib/desktop-agents/connections';
  import { AgentManagerModel } from '$lib/desktop-agents/manager-state.svelte';

  let {
    organizationId,
    manager,
  }: {
    organizationId: string;
    manager: AgentConnectionsBridge;
  } = $props();

  const model = untrack(() => new AgentManagerModel(manager, organizationId));
  $effect(() => () => model.dispose());
</script>

<AgentConnectionsPanel {model} variant="embedded" />
