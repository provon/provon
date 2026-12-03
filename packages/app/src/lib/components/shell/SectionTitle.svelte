<script lang="ts">
  import { cn } from '$lib/utils';

  type ContainerTag = 'div' | 'span';
  type TitleTag = 'h2' | 'h3' | 'p' | 'span';

  let {
    title,
    description,
    meta,
    containerTag = 'div',
    titleTag = 'h2',
    class: className,
  }: {
    title: string;
    description?: string;
    meta?: string | number;
    containerTag?: ContainerTag;
    titleTag?: TitleTag;
    class?: string;
  } = $props();

  const metaText = $derived(
    [description, meta === undefined || meta === null ? undefined : String(meta)]
      .filter((value): value is string => Boolean(value))
      .join(' · '),
  );
</script>

<svelte:element
  this={containerTag}
  class={cn('flex h-5 min-w-0 items-center gap-2 px-1', containerTag === 'span' && 'px-0', className)}
>
  <svelte:element
    this={titleTag}
    class="shrink-0 text-caption font-medium text-muted-foreground"
  >
    {title}
  </svelte:element>
  {#if metaText}
    <span class="size-[3px] shrink-0 rounded-full bg-muted-foreground/25" aria-hidden="true"></span>
    <span class="min-w-0 truncate text-caption font-normal text-muted-foreground">
      {metaText}
    </span>
  {/if}
</svelte:element>
