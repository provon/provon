<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Select from '$lib/components/ui/select';
  import { cn } from '$lib/utils';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import McpToolsCard from './McpToolsCard.svelte';
  import { useMcpConnectionController } from './mcp-connection-context';
  import {
    MCP_PUBLISH_STATE_ORDER,
    mcpAuthNotCallableNotice,
    mcpPublishStateBadge,
    mcpToneDotClass,
    mcpToolDetailsView,
  } from '../mcp-view-model';
  import type { McpPublishState } from '@provon/mcp/tools';

  const controller = useMcpConnectionController();
  const toolRows = $derived(
    controller.tools.map((tool) => ({
      ...mcpToolDetailsView(tool),
      source: tool,
    })),
  );

  const toolMeta = $derived.by(() => {
    const counts = controller.toolSummary;
    const parts = [
      `${toolRows.length} ${toolRows.length === 1 ? 'tool' : 'tools'}`,
      `${counts.published} published`,
    ];
    if (counts.draft > 0) parts.push(`${counts.draft} draft`);
    if (counts.deprecated > 0) parts.push(`${counts.deprecated} deprecated`);
    if (counts.archived > 0) parts.push(`${counts.archived} archived`);
    return parts.join(' · ');
  });
</script>

<section id="tools" class="scroll-mt-6">
  {#if !controller.callable}
    <div class="mb-3 rounded-2xl border border-warning/20 bg-warning/5 px-4 py-3 text-label">
      <p class="font-medium text-warning">Not callable yet</p>
      <p class="mt-0.5 text-muted-foreground">
        {#if !controller.data.server.enabled}
          This connection is paused. Re-enable it to proxy outbound calls.
        {:else if mcpAuthNotCallableNotice(controller.authStatus)}
          {mcpAuthNotCallableNotice(controller.authStatus)}
        {/if}
      </p>
    </div>
  {/if}

  <McpToolsCard
    tools={toolRows}
    meta={toolMeta}
    emptyTitle="No tools loaded"
    emptyDescription="Sync the upstream catalog to list tools and control their discovery with publish state."
  >
    {#snippet actions()}
      {#if controller.canManage}
        <Button
          variant="ghost"
          class="h-7 gap-1.5 rounded-full px-2.5 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
          onclick={controller.handleDiscover}
          disabled={controller.discovering}
          title="Read-only: list what the upstream exposes without saving the catalog"
        >
          <Search class="size-3.5" />
          {controller.discovering ? 'Discovering…' : 'Discover'}
        </Button>
        <Button
          variant="ghost"
          class="h-7 gap-1.5 rounded-full px-2.5 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
          onclick={controller.handleSync}
          disabled={controller.syncing}
        >
          <RefreshCw class={controller.syncing ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {controller.syncing ? 'Syncing…' : 'Sync catalog'}
        </Button>
      {/if}
    {/snippet}
    {#snippet trailing(tool)}
      {@const publish = mcpPublishStateBadge(tool.source.publishState)}
      {#if controller.canManage}
        <Select.Root
          type="single"
          value={tool.source.publishState}
          onValueChange={(value) =>
            value &&
            controller.handleUpdatePublishState(tool.source, value as McpPublishState)}
        >
          <Select.Trigger class="h-7 w-32 justify-between rounded-full px-3 text-caption shadow-none">
            {publish.label}
          </Select.Trigger>
          <Select.Content class="rounded-xl">
            {#each MCP_PUBLISH_STATE_ORDER as state}
              <Select.Item value={state} class="text-label">
                {mcpPublishStateBadge(state).label}
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {:else}
        <span class="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
          <span class={cn('size-1.5 rounded-full', mcpToneDotClass(publish.tone))}></span>
          {publish.label}
        </span>
      {/if}
    {/snippet}
  </McpToolsCard>
</section>
