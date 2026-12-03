<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as Empty from '$lib/components/ui/empty';
  import { cn } from '$lib/utils';
  import EmptyStateIllustration, {
    type EmptyStateIllustrationKind,
  } from './EmptyStateIllustration.svelte';

  let {
    title,
    description,
    illustration = 'generic',
    variant = 'empty',
    size = 'default',
    bordered = true,
    linkHref,
    linkText,
    class: className,
    details,
    actions,
  }: {
    title: string;
    description: string;
    illustration?: EmptyStateIllustrationKind;
    variant?: 'empty' | 'error';
    size?: 'default' | 'compact';
    /**
     * Whether the state renders its own border and fill. Set false when it is
     * already nested inside a bordered container (e.g. a detail card) so the
     * two containers do not frame each other.
     */
    bordered?: boolean;
    linkHref?: string;
    linkText?: string;
    class?: string;
    details?: Snippet;
    actions?: Snippet;
  } = $props();

  const isError = $derived(variant === 'error');
</script>

<Empty.Root
  data-variant={variant}
  data-size={size}
  role={isError ? 'alert' : 'status'}
  class={cn(
    'px-6',
    bordered && 'border border-border/70 bg-muted/50',
    size === 'default' ? 'min-h-64 py-12' : 'min-h-0 py-8',
    isError && bordered && 'border-destructive/30 bg-destructive/[0.04]',
    className,
  )}
>
  <Empty.Media class="mb-0">
    <EmptyStateIllustration kind={isError ? 'error' : illustration} />
  </Empty.Media>

  <Empty.Header class="max-w-xl gap-1.5">
    <h3 class={cn('m-0 text-title font-medium tracking-tight-title', isError && 'text-destructive')}>
      {title}
    </h3>
    <p
      class={cn(
        'm-0 max-w-md text-body leading-copy text-muted-foreground',
        isError && 'text-destructive',
      )}
    >
      {description}
    </p>
  </Empty.Header>

  {#if details || (linkHref && linkText) || actions}
    <Empty.Content class="max-w-xl gap-3 pt-1">
      {@render details?.()}

      {#if linkHref && linkText}
        <a
          class="relative inline-flex min-h-11 w-max items-center justify-self-center text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
          href={linkHref}>{linkText}</a
        >
      {/if}

      {@render actions?.()}
    </Empty.Content>
  {/if}
</Empty.Root>
