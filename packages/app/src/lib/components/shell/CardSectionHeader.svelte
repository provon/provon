<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import type { IconSource } from '$lib/components/ui/icon/icon-source';
  import { cn } from '$lib/utils';

  /**
   * Tone of the bare leading icon. The icon carries the section's status:
   * `success` for healthy/configured groups, `warning`/`destructive` for
   * attention states, `primary` for brand-accented groups, `muted` otherwise.
   */
  type IconTone = 'muted' | 'primary' | 'success' | 'warning' | 'destructive';

  let {
    icon,
    iconSnippet,
    title,
    description,
    meta,
    actions,
    iconTone = 'muted',
    class: className,
  }: {
    icon?: IconSource;
    iconSnippet?: Snippet;
    title: string;
    description?: string;
    meta?: string | number;
    actions?: Snippet;
    iconTone?: IconTone;
    class?: string;
  } = $props();

  const hasMeta = $derived(meta !== undefined && meta !== null);
  const hasActions = $derived(actions !== undefined);

  const iconToneClass = $derived(
    {
      muted: 'text-muted-foreground',
      primary: 'text-primary',
      success: 'text-success',
      warning: 'text-warning',
      destructive: 'text-destructive',
    }[iconTone],
  );
</script>

<div
  class={cn(
    'flex gap-2 px-5 pt-5 pb-2.5',
    // Fixed-width action controls (segmented tabs, buttons) stack below the
    // title on narrow screens; plain title/meta headers always stay on one row.
    hasActions
      ? 'flex-col sm:flex-row sm:items-center sm:justify-between'
      : 'flex-row items-center justify-between',
    className,
  )}
>
  <div class="flex min-w-0 items-center gap-3">
    <!-- Invisible 32px leading column: centers the bare icon on the same axis as
         the size-8 icon tiles in the list rows below, without adding height. -->
    <span class="flex w-8 shrink-0 items-center justify-center" aria-hidden="true">
      {#if iconSnippet}
        {@render iconSnippet()}
      {:else if icon}
        <Icon {icon} class={cn('size-4', iconToneClass)} />
      {/if}
    </span>
    <div class="flex min-w-0 items-center gap-2">
      <h2 class="shrink-0 text-body font-medium tracking-tight-title">{title}</h2>
      {#if description}
        <span
          class="size-[3px] shrink-0 rounded-full bg-muted-foreground/25"
          aria-hidden="true"
        ></span>
        <p class="min-w-0 truncate text-label text-muted-foreground">{description}</p>
      {/if}
    </div>
  </div>

  {#if hasMeta || hasActions}
    <div class="flex shrink-0 items-center gap-2">
      {#if hasMeta}
        <span class="text-label text-muted-foreground">{meta}</span>
      {/if}
      {@render actions?.()}
    </div>
  {/if}
</div>
