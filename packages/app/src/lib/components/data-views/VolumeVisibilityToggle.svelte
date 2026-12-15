<script lang="ts">
  import ChartColumn from '@lucide/svelte/icons/chart-column';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let {
    show = $bindable(true),
    label,
    displayLabel = 'Volume',
  }: {
    show?: boolean;
    /** Volume name used in the tooltip and aria-label, e.g. "trace volume". */
    label: string;
    /** Short visible chip text; collapses to the chart icon when narrow. */
    displayLabel?: string;
  } = $props();
</script>

<Tooltip.Root>
  <Tooltip.Trigger>
    {#snippet child({ props })}
      <ToolbarChip
        {...props}
        label={displayLabel}
        priority="normal"
        active={show}
        aria-pressed={show}
        onclick={() => (show = !show)}
        aria-label={show ? `Hide ${label}` : `Show ${label}`}
      >
        {#snippet icon()}
          <ChartColumn class="size-3.5" />
        {/snippet}
      </ToolbarChip>
    {/snippet}
  </Tooltip.Trigger>
  <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
    {show ? `Hide ${label}` : `Show ${label}`}
  </Tooltip.Content>
</Tooltip.Root>
