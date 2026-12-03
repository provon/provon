<script lang="ts" generics="T extends McpToolDetailsView">
  import type { Snippet } from 'svelte';
  import McpDetailCard from './McpDetailCard.svelte';
  import McpToolRow from './McpToolRow.svelte';
  import type { McpToolDetailsView } from '../mcp-view-model';

  let {
    meta,
    tools,
    emptyTitle,
    emptyDescription,
    actions,
    trailing,
  }: {
    meta?: string | number;
    tools: T[];
    emptyTitle: string;
    emptyDescription: string;
    actions?: Snippet;
    trailing?: Snippet<[T]>;
  } = $props();
</script>

<McpDetailCard title="Tools" {meta} {actions}>
  {#if tools.length === 0}
    <div class="rounded-2xl border border-dashed border-border/60 px-4 py-6">
      <p class="text-label font-medium">{emptyTitle}</p>
      <p class="mt-1 text-caption text-muted-foreground">{emptyDescription}</p>
    </div>
  {:else}
    <div class="grid gap-2">
      {#each tools as tool (tool.id)}
        <McpToolRow {tool} {trailing} />
      {/each}
    </div>
  {/if}
</McpDetailCard>
