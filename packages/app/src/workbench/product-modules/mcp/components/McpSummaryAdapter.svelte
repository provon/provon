<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import Cable from '@lucide/svelte/icons/cable';
  import CirclePlay from '@lucide/svelte/icons/circle-play';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Power from '@lucide/svelte/icons/power';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Wifi from '@lucide/svelte/icons/wifi';
  import McpSummary from './McpSummary.svelte';
  import McpUsageActions from './McpUsageActions.svelte';
  import { useMcpConnectionController } from './mcp-connection-context';
  import {
    mcpAuthGapBadge,
    mcpAuthIsCallable,
    mcpAuthNotCallableNotice,
    mcpServerDisplayName,
    mcpServerEndpointSummary,
    mcpServerStatusBadge,
    mcpSourceKindLabel,
    mcpToneDotClass,
  } from '../mcp-view-model';

  const controller = useMcpConnectionController();
  const status = $derived(mcpServerStatusBadge(controller.data.server));
  const authGap = $derived(mcpAuthGapBadge(controller.data.server.authStatus));
</script>

<McpSummary
  title={mcpServerDisplayName(controller.data.server)}
  onBack={controller.onBack}
  backLabel="Back to MCP"
>
  {#snippet icon()}
    <Cable class="size-4" />
  {/snippet}
  {#snippet metadata()}
    <span class="inline-flex shrink-0 items-center gap-1.5" title={status.hint}>
      <span class={cn('size-1.5 rounded-full', mcpToneDotClass(status.tone))}></span>
      {status.label}
    </span>
    <span aria-hidden="true">·</span>
    <span class="shrink-0">{mcpSourceKindLabel(controller.data.server)} · HTTP</span>
    <span aria-hidden="true">·</span>
    <span class="min-w-0 truncate max-w-56 sm:max-w-80">
      {mcpServerEndpointSummary(controller.data.server)}
    </span>
    {#if authGap}
      <span aria-hidden="true">·</span>
      <span
        class="shrink-0 {authGap.tone === 'danger' ? 'text-destructive' : 'text-warning'}"
        title={authGap.hint}
      >
        {authGap.label}
      </span>
    {/if}
  {/snippet}
  {#snippet actions()}
    <McpUsageActions
      projectSlug={controller.data.projectSlug}
      mcpLabel={mcpServerDisplayName(controller.data.server)}
      mcpConfigName={controller.data.server.id}
      tools={controller.tools
        .filter((tool) => tool.publishState === 'published')
        .map((tool) => ({
          name: tool.normalizedToolName,
          title: tool.title || tool.normalizedToolName,
          description: tool.description,
        }))}
      ready={controller.usageReady}
      blockedTitle="This connection is not callable yet"
      blockedDescription={
        !controller.data.server.enabled
          ? 'Enable the connection before using it.'
          : controller.data.server.connectionStatus !== 'reachable'
            ? 'Test the connection successfully before using it.'
            : !mcpAuthIsCallable(controller.authStatus)
              ? mcpAuthNotCallableNotice(controller.authStatus)
              : 'Publish at least one tool before using this connection.'
      }
    />

    {#if controller.canManage}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon"
              class="text-muted-foreground hover:text-foreground"
              aria-label="More server actions"
            >
              <MoreHorizontal class="size-4" />
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="z-(--z-popover) w-48">
          <DropdownMenu.Item
            class="cursor-pointer gap-2 text-label"
            disabled={controller.testing}
            onclick={controller.handleTest}
          >
            <Wifi class="size-3.5" />
            {controller.testing ? 'Testing…' : 'Test connection'}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            class="cursor-pointer gap-2 text-label"
            onclick={controller.openEdit}
          >
            <Pencil class="size-3.5" />
            Edit
          </DropdownMenu.Item>
          <DropdownMenu.Item
            class="cursor-pointer gap-2 text-label"
            onclick={() => controller.handleToggleEnabled(!controller.data.server.enabled)}
          >
            {#if controller.data.server.enabled}
              <Power class="size-3.5" />
              Disable
            {:else}
              <CirclePlay class="size-3.5" />
              Enable
            {/if}
          </DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            variant="destructive"
            class="cursor-pointer gap-2 text-label text-destructive"
            onclick={controller.requestDeleteServer}
          >
            <Trash2 class="size-3.5" />
            Delete server
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  {/snippet}
</McpSummary>
