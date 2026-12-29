<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
  import type { McpAccessPolicy } from '@provon/mcp/policies';
  import type { McpServerRecord } from '@provon/mcp/servers';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CirclePlay from '@lucide/svelte/icons/circle-play';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import PlugZap from '@lucide/svelte/icons/plug-zap';
  import Power from '@lucide/svelte/icons/power';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Wifi from '@lucide/svelte/icons/wifi';
  import Wrench from '@lucide/svelte/icons/wrench';
  import { mcpServerToolCoverage } from '../mcp-tool-exposure';
  import {
    BUILT_IN_MCPS,
    mcpAuthGapBadge,
    mcpBuiltInOwnsTool,
    mcpGatewayPausedBadge,
    mcpServerDisplayName,
    mcpServerEndpointSummary,
    mcpServerStatusBadge,
    mcpSourceKindLabel,
    mcpToneDotClass,
    type BadgeTone,
    type BuiltInMcpDefinition,
    type McpServerAction,
    type McpServerStatusBadge,
  } from '../mcp-view-model';

  let {
    servers,
    totalServers,
    tools,
    policies,
    policiesAvailable,
    gatewayPaused,
    attentionOnly,
    canManage,
    onAction,
    onOpenBuiltIn,
    onOpenServer,
    onClearAttention,
  }: {
    servers: McpServerRecord[];
    totalServers: number;
    tools: McpCatalogToolView[];
    policies: McpAccessPolicy[];
    policiesAvailable: boolean;
    gatewayPaused: boolean;
    attentionOnly: boolean;
    canManage: boolean;
    onAction: (action: McpServerAction, server: McpServerRecord) => void;
    onOpenBuiltIn: (mcp: BuiltInMcpDefinition) => void;
    onOpenServer: (server: McpServerRecord) => void;
    onClearAttention: () => void;
  } = $props();

  const availableBadge: McpServerStatusBadge = {
    label: 'Available',
    tone: 'success',
    hint: 'Served by the project gateway and available to callers.',
  };

  const sortedServers = $derived(
    [...servers].sort((a, b) => mcpServerDisplayName(a).localeCompare(mcpServerDisplayName(b))),
  );

  const builtInToolTotal = $derived(
    BUILT_IN_MCPS.reduce(
      (total, mcp) => total + tools.filter((tool) => mcpBuiltInOwnsTool(mcp, tool)).length,
      0,
    ),
  );

  const sectionMeta = $derived(
    attentionOnly
      ? `${servers.length} of ${totalServers} ${totalServers === 1 ? 'server' : 'servers'}`
      : `${totalServers} ${totalServers === 1 ? 'server' : 'servers'}`,
  );

  function builtInToolCount(mcp: BuiltInMcpDefinition): number {
    return tools.filter((tool) => mcpBuiltInOwnsTool(mcp, tool)).length;
  }

  function statusTextClass(tone: BadgeTone): string {
    if (tone === 'danger') return 'text-destructive';
    if (tone === 'warning') return 'text-warning';
    return 'text-muted-foreground';
  }
</script>

<div class="space-y-8">
  {#if !attentionOnly}
    <section>
      <div class="flex items-baseline justify-between gap-3">
        <h2 class="text-title font-medium">Built-in MCPs</h2>
        <span class="text-caption tabular-nums text-muted-foreground">
          {builtInToolTotal} {builtInToolTotal === 1 ? 'tool' : 'tools'}
        </span>
      </div>
      <div class="mt-2 grid gap-2">
        {#each BUILT_IN_MCPS as mcp (mcp.id)}
          {@const toolCount = builtInToolCount(mcp)}
          {@const status = gatewayPaused ? mcpGatewayPausedBadge() : availableBadge}
          <button
            type="button"
            class="group flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border/60 p-2.5 pl-3 text-left transition-colors hover:bg-card"
            onclick={() => onOpenBuiltIn(mcp)}
          >
            <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted dark:bg-white">
              <img class="size-5" src={mcp.iconHref} alt="" aria-hidden="true" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-2">
                <span class="truncate text-subhead font-medium">{mcp.label}</span>
                <span class="inline-flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                  <span class={cn('size-1.5 rounded-full', mcpToneDotClass(status.tone))}></span>
                  {status.label}
                </span>
              </span>
              <span class="mt-0.5 block truncate text-label text-muted-foreground">
                {toolCount} {toolCount === 1 ? 'tool' : 'tools'} · Default allow
              </span>
            </span>
            <ChevronRight
              class="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        {/each}
      </div>
    </section>
  {/if}

  <section>
    <div class="flex items-baseline justify-between gap-3">
      <h2 class="text-title font-medium">{attentionOnly ? 'Needs attention' : 'Servers'}</h2>
      <span class="text-caption tabular-nums text-muted-foreground">{sectionMeta}</span>
    </div>
    <div class="mt-2 grid gap-2">
      {#if sortedServers.length === 0}
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-border/60 px-4 py-4">
          <p class="text-label text-muted-foreground">
            {attentionOnly
              ? 'Nothing needs attention.'
              : 'No servers yet. Add a remote MCP server or import an OpenAPI document.'}
          </p>
          {#if attentionOnly}
            <Button variant="ghost" class="h-8 rounded-full px-3 text-label" onclick={onClearAttention}>
              Show all servers
            </Button>
          {/if}
        </div>
      {:else}
        {#each sortedServers as server (server.id)}
          {@const status = gatewayPaused ? mcpGatewayPausedBadge() : mcpServerStatusBadge(server)}
          {@const authGap = gatewayPaused ? null : mcpAuthGapBadge(server.authStatus)}
          {@const coverage = mcpServerToolCoverage(server.id, tools, policies)}
          <div class="group flex items-center gap-2 rounded-2xl border border-border/60 p-2.5 pl-3 transition-colors hover:bg-card">
            <button
              type="button"
              class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
              onclick={() => onOpenServer(server)}
            >
              <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <PlugZap class="size-4" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="max-w-full truncate text-subhead font-medium">
                    {mcpServerDisplayName(server)}
                  </span>
                  <span class="shrink-0 text-caption text-muted-foreground">
                    {mcpSourceKindLabel(server)}
                  </span>
                  <span class="inline-flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                    <span class={cn('size-1.5 rounded-full', mcpToneDotClass(status.tone))}></span>
                    {status.label}
                  </span>
                  {#if authGap}
                    <span
                      class="shrink-0 text-caption {statusTextClass(authGap.tone)}"
                      title={authGap.hint}
                    >
                      {authGap.label}
                    </span>
                  {/if}
                </span>
                <span class="mt-0.5 block truncate text-label text-muted-foreground">
                  {mcpServerEndpointSummary(server)}
                </span>
              </span>
            </button>

            <div class="flex shrink-0 items-center gap-2 text-caption text-muted-foreground">
              {#if coverage.counts.total === 0}
                <span class="hidden sm:inline">No tools synced</span>
              {:else if coverage.counts.listed === 0}
                <span class="hidden text-warning sm:inline">
                  {coverage.counts.total} draft · Not published
                </span>
              {:else}
                <span class="hidden whitespace-nowrap sm:inline">
                  {coverage.counts.listed} published{#if policiesAvailable}<span
                      class="max-md:hidden"
                      class:text-warning={coverage.allowedListed === 0}
                    > · {coverage.allowedListed}/{coverage.counts.listed} allowed</span>{/if}
                </span>
              {/if}

              {#if canManage}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <button
                        {...props}
                        type="button"
                        class="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
                        aria-label={`More actions for ${mcpServerDisplayName(server)}`}
                      >
                        <MoreHorizontal class="size-4" />
                      </button>
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end" class="z-(--z-popover) w-48">
                    <DropdownMenu.Item
                      class="cursor-pointer gap-2 text-label"
                      onclick={() => onAction('test', server)}
                    >
                      <Wifi class="size-3.5" />
                      Test connection
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      class="cursor-pointer gap-2 text-label"
                      onclick={() => onAction('sync', server)}
                    >
                      <RefreshCw class="size-3.5" />
                      Sync catalog
                    </DropdownMenu.Item>
                    {#if coverage.counts.draft > 0 || (coverage.counts.total > 0 && coverage.counts.listed === 0)}
                      <DropdownMenu.Item
                        class="cursor-pointer gap-2 text-label"
                        onclick={() => onAction('review-tools', server)}
                      >
                        <Wrench class="size-3.5" />
                        Review tools
                      </DropdownMenu.Item>
                    {/if}
                    {#if coverage.counts.listed > 0 && coverage.allowedListed < coverage.counts.listed}
                      <DropdownMenu.Item
                        class="cursor-pointer gap-2 text-label"
                        onclick={() => onAction('review-access', server)}
                      >
                        <ShieldCheck class="size-3.5" />
                        Review access
                      </DropdownMenu.Item>
                    {/if}
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      class="cursor-pointer gap-2 text-label"
                      onclick={() => onAction('toggle', server)}
                    >
                      {#if server.enabled}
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
                      onclick={() => onAction('remove', server)}
                    >
                      <Trash2 class="size-3.5" />
                      Remove server…
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}

              <ChevronRight
                class="size-4 transition-transform group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </section>
</div>
