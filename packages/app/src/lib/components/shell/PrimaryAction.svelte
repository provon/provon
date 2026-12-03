<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';

  let {
    children,
    class: className,
    href,
    type = 'button',
    disabled,
    ...rest
  }: {
    children?: Snippet;
    class?: string;
    href?: string;
    type?: 'button' | 'submit' | 'reset';
    disabled?: boolean;
    [key: string]: unknown;
  } = $props();

  const classList =
    'inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-transparent bg-primary px-3.5 text-body font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50';
</script>

{#if href}
  <a {href} class={cn(classList, className)} {...rest}>
    {@render children?.()}
  </a>
{:else}
  <button {type} {disabled} class={cn(classList, className)} {...rest}>
    {@render children?.()}
  </button>
{/if}
