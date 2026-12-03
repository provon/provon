<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  type Variant = 'default' | 'glass' | 'card';
  type Justify = 'start' | 'between';

  let {
    variant = 'default',
    justify = 'start',
    class: className,
    children,
  }: {
    variant?: Variant;
    justify?: Justify;
    class?: string;
    children?: Snippet;
  } = $props();

  function variantClass(variantValue: Variant): string {
    switch (variantValue) {
      case 'default':
        return 'border-b border-border bg-background';
      case 'glass':
        return 'border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80';
      case 'card':
        return 'rounded-lg border border-border bg-card';
    }
  }
</script>

<div
  class={cn(
    'flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-3 py-2',
    variantClass(variant),
    justify === 'between' && 'justify-between',
    className,
  )}
>
  {@render children?.()}
</div>
