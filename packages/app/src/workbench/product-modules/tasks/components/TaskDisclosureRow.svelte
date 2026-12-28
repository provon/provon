<script lang="ts">
  import type { Snippet } from 'svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import { cn } from '$lib/utils';

  let {
    icon,
    title,
    open,
    expandable = true,
    running = false,
    onToggle,
    expandOnRowClick = true,
    keepContentWhenOpen = false,
    collapsedContent,
    headerAccessory,
    children,
    class: className = '',
    rowClass = '',
    leadingClass = '',
    titleClass = '',
    contentClass = '',
  }: {
    icon: Snippet;
    title: string;
    open: boolean;
    expandable?: boolean;
    running?: boolean;
    onToggle: () => void;
    expandOnRowClick?: boolean;
    keepContentWhenOpen?: boolean;
    collapsedContent?: Snippet;
    headerAccessory?: Snippet;
    children?: Snippet;
    class?: string;
    rowClass?: string;
    leadingClass?: string;
    titleClass?: string;
    contentClass?: string;
  } = $props();

  const rowExpands = $derived(expandable && expandOnRowClick);

  function onRowKeydown(event: KeyboardEvent): void {
    if (!rowExpands) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onToggle();
  }
</script>

<div class={cn('flex min-w-0 flex-col', className)} data-open={open || undefined}>
  <div class="flex min-w-0 items-center">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class={cn('task-disclosure-row group flex h-6 min-w-0 flex-1 items-center', rowClass)}
      role={rowExpands ? 'button' : undefined}
      tabindex={rowExpands ? 0 : undefined}
      aria-expanded={rowExpands ? open : undefined}
      onclick={rowExpands ? onToggle : undefined}
      onkeydown={onRowKeydown}
    >
      <span
        class={cn(
          'relative mr-1.5 inline-flex size-4 shrink-0 items-center justify-center',
          leadingClass,
        )}
        aria-hidden="true"
      >
        {#if open && expandable}
          <ChevronUp class="size-3.5" />
        {:else if expandable}
          <span class="task-disclosure-icon inline-flex items-center justify-center">
            {@render icon()}
          </span>
          <ChevronDown class="task-disclosure-chevron absolute size-3.5" />
        {:else}
          {@render icon()}
        {/if}
      </span>
      <span
        class={cn(
          'flex min-w-0 items-center text-label leading-6',
          running && 'task-row-shimmer',
          contentClass,
        )}
      >
        <span class={cn('shrink-0', titleClass)}>{title}</span>
        {#if keepContentWhenOpen || !open}
          {@render collapsedContent?.()}
        {/if}
      </span>
    </div>
    {@render headerAccessory?.()}
  </div>
  {#if open}
    {@render children?.()}
  {/if}
</div>

<style>
  .task-disclosure-row {
    color: var(--muted-foreground);
    transition: color 100ms ease;
  }

  .task-disclosure-row[role='button'] {
    cursor: pointer;
  }

  .task-disclosure-row:hover,
  .task-disclosure-row:focus-visible {
    color: var(--foreground);
  }

  .task-disclosure-row:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--ring);
    border-radius: var(--radius-sm);
  }

  .task-disclosure-icon {
    transition: opacity 100ms ease;
  }

  .task-disclosure-chevron {
    opacity: 0;
    transition: opacity 100ms ease;
  }

  .task-disclosure-row:hover .task-disclosure-icon,
  .task-disclosure-row:focus-visible .task-disclosure-icon {
    opacity: 0;
  }

  .task-disclosure-row:hover .task-disclosure-chevron,
  .task-disclosure-row:focus-visible .task-disclosure-chevron {
    opacity: 1;
  }

  .task-row-shimmer {
    background-image: linear-gradient(
      90deg,
      var(--muted-foreground) 0%,
      var(--foreground) 50%,
      var(--muted-foreground) 100%
    );
    background-size: 200% 100%;
    background-clip: text;
    -webkit-background-clip: text;
    color: transparent;
    animation: task-row-shimmer 1.6s linear infinite;
  }

  @keyframes task-row-shimmer {
    from {
      background-position: 200% 0;
    }

    to {
      background-position: -200% 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .task-disclosure-row,
    .task-disclosure-icon,
    .task-disclosure-chevron {
      transition: none;
    }

    .task-row-shimmer {
      animation: none;
      color: var(--muted-foreground);
      background: none;
    }
  }
</style>
