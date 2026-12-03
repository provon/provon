<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import PrimaryAction from '$lib/components/shell/PrimaryAction.svelte';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';

  /**
   * The single-row toolbar shell for the comparison canvas.
   *
   * This shell owns the common row contract:
   *
   * - `leading`: page navigation rendered before the shared-variable controls;
   * - `children`: shared-variable controls (system prompt, parameters, tools);
   * - `actions`: page-specific controls in the right cluster;
   * - the single run-all / stop-all control for the whole canvas.
   *
   * The row never wraps: the shared cluster scrolls horizontally on narrow
   * widths while the page actions and the run control stay pinned.
   */
  interface Props {
    runCount: number;
    runningCount?: number;
    /** Hide Run all (instead of showing it disabled) when the canvas is empty. */
    runAllHidden?: boolean;
    onRunAll?: () => void;
    onStopAll?: () => void;
    /** Page navigation, before the shared-variable popovers. */
    leading?: Snippet;
    /** Left cluster: shared-variable popovers. */
    children?: Snippet;
    /** Right cluster, before Run all: page-specific actions. */
    actions?: Snippet;
  }

  let {
    runCount,
    runningCount = 0,
    runAllHidden = false,
    onRunAll,
    onStopAll,
    leading,
    children,
    actions,
  }: Props = $props();

  const anyRunning = $derived(runningCount > 0);
</script>

<div class="flex h-10 shrink-0 items-center gap-2">
  <div
    class="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    {@render leading?.()}
    {@render children?.()}
  </div>

  <div class="flex shrink-0 items-center gap-1.5">
    {@render actions?.()}

    {#if anyRunning}
      <Button
        variant="ghost"
        size="sm"
        class="h-8 gap-1.5 px-2.5 text-warning-muted-foreground hover:text-warning-muted-foreground"
        onclick={() => onStopAll?.()}
      >
        <Square class="size-3.5" />
        <span class="font-medium">Stop {runningCount}</span>
      </Button>
    {:else if !runAllHidden}
      <PrimaryAction disabled={runCount === 0} onclick={() => onRunAll?.()}>
        <Play class="size-3.5" />
        Run all
      </PrimaryAction>
    {/if}
  </div>
</div>
