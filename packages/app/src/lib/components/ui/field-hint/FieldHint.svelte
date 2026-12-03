<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';
  import Info from '@lucide/svelte/icons/info';

  let {
    text,
    label = 'Help information',
    side = 'top',
  }: {
    text: string;
    label?: string;
    side?: 'top' | 'right' | 'bottom' | 'left';
  } = $props();
</script>

<Tooltip.Provider delayDuration={150}>
  <Tooltip.Root>
    <Tooltip.Trigger>
      {#snippet child({ props })}
        <button
          {...props}
          type="button"
          aria-label={label}
          class="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden"
        >
          <Info class="size-3" />
        </button>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content {side} class="max-w-xs text-caption leading-relaxed p-2.5 z-50">
      {text}
    </Tooltip.Content>
  </Tooltip.Root>
</Tooltip.Provider>
