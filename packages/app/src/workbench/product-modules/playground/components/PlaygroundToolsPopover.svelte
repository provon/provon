<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import { cn } from '$lib/utils';
  import Wrench from '@lucide/svelte/icons/wrench';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import {
    playgroundToolMatchesQuery,
    type PlaygroundToolGroup,
  } from '../client/playground-tool-catalog';

  /**
   * Canvas-scoped MCP tool picker. Tool enablement is a canvas setting: one
   * popover in the toolbar controls every model column, so a comparison never
   * silently differs in which tools it could call.
   *
   * The picker shows the whole project catalog, not just the invocable set:
   * blocked rows stay visible (disabled, with a reason) and link to the MCP
   * management page where publish / connection / authorization is governed.
   */
  interface Props {
    groups: PlaygroundToolGroup[];
    enabledCount: number;
    /** False when the project-wide MCP gateway is paused. */
    gatewayEnabled: boolean;
    mcpHref: string;
    disabled?: boolean;
    onToggleTool: (toolName: string) => void;
    /** Replace the canvas selection with the given tool names. */
    onEnableNames: (toolNames: string[]) => void;
  }

  let {
    groups,
    enabledCount,
    gatewayEnabled,
    mcpHref,
    disabled = false,
    onToggleTool,
    onEnableNames,
  }: Props = $props();

  let query = $state('');

  const visibleGroups = $derived(
    groups
      .map((group) => ({
        ...group,
        rows: group.rows.filter((row) => playgroundToolMatchesQuery(row, query)),
      }))
      .filter((group) => group.rows.length > 0),
  );
  const totalRows = $derived(groups.reduce((sum, group) => sum + group.rows.length, 0));
  const selectableNames = $derived(
    groups.flatMap((group) => group.rows.filter((row) => row.selectable).map((row) => row.name)),
  );
  const allSelected = $derived(
    selectableNames.length > 0 && enabledCount === selectableNames.length,
  );

  function groupSelectableNames(group: PlaygroundToolGroup): string[] {
    return group.rows.filter((row) => row.selectable).map((row) => row.name);
  }

  function groupEnabledCount(group: PlaygroundToolGroup): number {
    return group.rows.filter((row) => row.enabled).length;
  }

  function toggleGroup(group: PlaygroundToolGroup): void {
    const names = groupSelectableNames(group);
    const everyEnabled = names.length > 0 && groupEnabledCount(group) === names.length;
    const next = new Set(
      groups.flatMap((g) => g.rows.filter((row) => row.enabled).map((row) => row.name)),
    );
    for (const name of names) {
      if (everyEnabled) next.delete(name);
      else next.add(name);
    }
    onEnableNames([...next]);
  }

  function toggleAll(): void {
    if (allSelected) {
      onEnableNames([]);
    } else {
      onEnableNames([...selectableNames]);
    }
  }
</script>

<Popover.Root>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="sm"
        class="h-8 shrink-0 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
        {disabled}
      >
        <Wrench class="size-3.5" />
        <span class="font-medium">Tools</span>
        <span
          class={cn(
            'rounded-sm px-1.5 font-mono text-caption tabular-nums',
            enabledCount > 0 ? 'bg-primary/10 text-primary' : 'bg-muted',
          )}
        >
          {enabledCount}
        </span>
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="start" sideOffset={6} class="w-96 gap-0 p-0">
    <div class="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2">
      <Popover.Title class="text-label font-semibold">MCP tools</Popover.Title>
      <Button
        variant="ghost"
        size="sm"
        class="h-6 shrink-0 px-2 text-caption"
        onclick={toggleAll}
        disabled={selectableNames.length === 0}
      >
        {allSelected ? 'Clear all' : 'Select all'}
      </Button>
    </div>

    <div class="px-3 pb-2">
      <Input
        bind:value={query}
        class="h-7 text-label"
        placeholder="Search tools..."
        aria-label="Search tools"
      />
    </div>

    {#if !gatewayEnabled}
      <div
        class="mx-3 mb-2 flex items-start gap-2 rounded-md bg-warning-muted px-2.5 py-2 text-caption text-warning-muted-foreground"
      >
        <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />
        <span>The MCP gateway is paused for this project, so no tools can run.</span>
      </div>
    {/if}

    <div class="max-h-80 overflow-y-auto">
      {#if totalRows === 0}
        <p class="px-3 py-6 text-center text-caption text-muted-foreground">
          No MCP tools are available in this project yet.
        </p>
      {:else if visibleGroups.length === 0}
        <p class="px-3 py-6 text-center text-caption text-muted-foreground">
          No tools match the search.
        </p>
      {/if}

      {#each visibleGroups as group (group.key)}
        <div class="py-1 first:pt-0 last:pb-0">
          <div class="flex items-center justify-between gap-2 bg-muted/50 px-3 py-1.5">
            <span class="truncate text-caption font-semibold text-muted-foreground">
              {group.label}
            </span>
            {#if groupSelectableNames(group).length > 0}
              <button
                type="button"
                class="shrink-0 text-caption text-primary hover:underline"
                onclick={() => toggleGroup(group)}
              >
                {groupEnabledCount(group) === groupSelectableNames(group).length &&
                groupSelectableNames(group).length > 0
                  ? 'Clear'
                  : 'Select group'}
              </button>
            {/if}
          </div>
          {#each group.rows as row (row.name)}
            <label
              class={cn(
                'flex items-start gap-2 px-3 py-2 hover:bg-muted/60',
                !row.selectable && 'cursor-not-allowed opacity-60 hover:bg-transparent',
              )}
            >
              <input
                type="checkbox"
                class="mt-0.5"
                checked={row.enabled}
                disabled={!row.selectable}
                onchange={() => onToggleTool(row.name)}
              />
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5">
                  <span class="truncate text-label font-medium text-foreground">{row.title}</span>
                  {#if row.deprecated}
                    <span
                      class="shrink-0 rounded-sm border border-warning/40 px-1 text-micro text-warning-muted-foreground"
                    >
                      Deprecated
                    </span>
                  {/if}
                </span>
                {#if row.description}
                  <span class="line-clamp-2 block text-caption text-muted-foreground">
                    {row.description}
                  </span>
                {/if}
                {#if row.blockedReason}
                  <span class="mt-0.5 block text-caption font-medium text-destructive">
                    {row.blockedReason}
                  </span>
                {/if}
              </span>
            </label>
          {/each}
        </div>
      {/each}
    </div>

    <div class="flex justify-end px-3 pb-2">
      <Button variant="ghost" size="sm" class="h-6 gap-1 px-2 text-caption" href={mcpHref}>
        <ExternalLink class="size-3" />
        Manage MCPs
      </Button>
    </div>
  </Popover.Content>
</Popover.Root>
