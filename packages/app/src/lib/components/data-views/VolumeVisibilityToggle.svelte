<script lang="ts">
  import ChartColumn from '@lucide/svelte/icons/chart-column';
  import { Button } from '$lib/components/ui/button';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let {
    show = $bindable(true),
    label,
  }: {
    show?: boolean;
    /** Volume name used in the tooltip and aria-label, e.g. "traces volume". */
    label: string;
  } = $props();
</script>

<Tooltip.Root>
  <Tooltip.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="icon-lg"
        class="shrink-0 text-muted-foreground hover:text-foreground {show
          ? 'bg-muted text-foreground'
          : ''}"
        aria-pressed={show}
        onclick={() => (show = !show)}
        aria-label={show ? `Hide ${label}` : `Show ${label}`}
      >
        <ChartColumn class="size-3.5" />
      </Button>
    {/snippet}
  </Tooltip.Trigger>
  <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
    {show ? `Hide ${label}` : `Show ${label}`}
  </Tooltip.Content>
</Tooltip.Root>
