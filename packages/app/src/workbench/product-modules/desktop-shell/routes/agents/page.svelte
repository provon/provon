<script lang="ts">
  import AgentConnectionsPanel from '$lib/desktop-agents/AgentConnectionsPanel.svelte';
  import AgentStatusIcon from '$lib/desktop-agents/AgentStatusIcon.svelte';
  import { AgentManagerModel } from '$lib/desktop-agents/manager-state.svelte';
  import { organizationBannerPresentation } from '$lib/desktop-agents/manager-view';
  import { desktopShellBridge } from '$lib/desktop-shell/bridge';
  import ShellFrame from '../../components/ShellFrame.svelte';

  const model = new AgentManagerModel(desktopShellBridge('provonShellAgents'));
  $effect(() => () => model.dispose());

  $effect(() => {
    document.body.dataset.busy = model.busy ? 'true' : 'false';
    return () => {
      delete document.body.dataset.busy;
    };
  });

  const banner = $derived(organizationBannerPresentation(model.view, model.failed));
</script>

<svelte:head>
  <title>Agents on This Computer · Provon</title>
</svelte:head>

<ShellFrame variant="agents">
  <header class="mb-1.5 flex shrink-0 items-center gap-2.5">
    <h1 class="m-0 shrink-0 text-title font-medium tracking-tight-title whitespace-nowrap">
      Agents on This Computer
    </h1>
    <div
      id="organization"
      class="flex min-w-0 items-center gap-1.5 text-label font-medium {banner?.tone === 'organization'
        ? 'text-success-muted-foreground'
        : 'font-normal text-muted-foreground'}"
    >
      {#if banner}<AgentStatusIcon name={banner.icon} /><span
          class="min-w-0 truncate"
          title={banner.title}>{banner.text}</span
        >{/if}
    </div>
  </header>

  <AgentConnectionsPanel {model} />
</ShellFrame>
