<script lang="ts">
  import Download from '@lucide/svelte/icons/download';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { cn } from '$lib/utils';
  import { updateIndicatorCopy } from '$lib/desktop-updates';
  import { desktopUpdateSource } from '$lib/desktop-updates.svelte';

  let { variant = 'sidebar' }: { variant?: 'sidebar' | 'topbar' } = $props();

  const source = desktopUpdateSource();
  const copy = $derived(source ? updateIndicatorCopy(source) : null);

  async function open(): Promise<void> {
    if (!source || copy?.disabled) return;
    await source.open();
  }
</script>

{#if source && copy}
  <Tooltip.Provider delayDuration={300}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class={cn(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-info/20 bg-info/8 px-2.5 text-caption font-medium text-info transition-colors hover:bg-info/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 aria-disabled:cursor-default aria-disabled:hover:bg-info/8',
              variant === 'sidebar' ? 'w-full' : 'w-auto',
            )}
            aria-label={copy.label}
            aria-disabled={copy.disabled}
            onclick={() => void open()}
          >
            <span class="flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
              {#if copy.icon === 'error'}
                <span class="size-1.5 rounded-full bg-current"></span>
              {:else if copy.icon === 'spinner'}
                <LoaderCircle class="size-3.5 motion-safe:animate-spin" />
              {:else}
                <Download class="size-3.5" />
              {/if}
            </span>
            <span class={cn('min-w-0 truncate', copy.progress && 'flex-1 text-end tabular-nums')}>
              {copy.label}
            </span>
          </button>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content
        side={variant === 'sidebar' ? 'top' : 'bottom'}
        sideOffset={6}
        class="whitespace-pre-line text-caption"
      >
        {copy.detail}
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/if}
