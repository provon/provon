<script lang="ts">
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import type { DecisionModelRow, DecisionModelStatus } from './decision-models-view';

  let { rows }: { rows: DecisionModelRow[] } = $props();

  function statusLabel(status: DecisionModelStatus): string {
    if (status === 'ready') return 'Ready';
    if (status === 'disabled') return 'Disabled';
    return 'Needs key';
  }

  function statusDotClass(status: DecisionModelStatus): string {
    if (status === 'ready') return 'bg-success';
    if (status === 'needs-key') return 'bg-warning';
    return 'bg-muted-foreground/40';
  }
</script>

<div id="models">
  <section class="space-y-3">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="text-title font-medium">Decision models</h2>
      <span class="text-caption tabular-nums text-muted-foreground">
        {rows.length} {rows.length === 1 ? 'model' : 'models'}
      </span>
    </div>

    {#if rows.length === 0}
      <EmptyState
        size="compact"
        bordered={false}
        title="No decision models"
        description="Add a mapping above, or leave the key on All to route the endpoint's models."
      />
    {:else}
      <div class="grid gap-2">
        {#each rows as row (row.key)}
          <div class="flex min-w-0 items-center gap-3 rounded-2xl border border-border/60 p-3 transition-colors hover:bg-card">
            <span class="min-w-0 flex-1">
              <span class="flex min-w-0 items-center gap-2">
                <span class="truncate font-mono text-subhead font-medium" title={row.gatewayModelId}>
                  {row.gatewayModelId}
                </span>
                <span class="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
                  <span class="size-1.5 rounded-full {statusDotClass(row.status)}"></span>
                  {statusLabel(row.status)}
                </span>
              </span>
              <span class="mt-0.5 block truncate text-caption text-muted-foreground">
                {row.description ??
                  (row.upstreamModelId ? `Upstream ${row.upstreamModelId}` : 'Endpoint default')}
              </span>
            </span>
            {#if row.keyName}
              <span class="shrink-0 text-caption text-muted-foreground">{row.keyName}</span>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </section>
</div>
