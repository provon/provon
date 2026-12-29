<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    maxWidth = '8xl',
    gap = 'default',
    overflow = 'page',
    bleed = false,
    children,
  }: {
    maxWidth?: '5xl' | '6xl' | '7xl' | '8xl';
    gap?: 'default' | 'compact' | 'relaxed';
    overflow?: 'page' | 'contained';
    bleed?: boolean;
    children?: Snippet;
  } = $props();

  const maxWidthClass = $derived(
    maxWidth === '5xl'
      ? 'max-w-5xl'
      : maxWidth === '6xl'
        ? 'max-w-6xl'
        : maxWidth === '7xl'
          ? 'max-w-7xl'
          : 'max-w-[96rem]',
  );
  const gapClass = $derived(
    gap === 'compact' ? 'gap-4' : gap === 'relaxed' ? 'gap-8' : 'gap-6',
  );
  const heightClass = $derived(
    overflow === 'contained' ? 'min-h-0 overflow-hidden' : 'min-h-min',
  );
  const frameClass = $derived(
    bleed
      ? `flex h-full w-full flex-col ${gapClass} ${heightClass}`
      : `mx-auto flex h-full w-full flex-col px-6 pt-4 pb-6 lg:px-8 lg:pt-6 lg:pb-8 ${gapClass} ${maxWidthClass} ${heightClass}`,
  );
</script>

<!--
  Content pages grow through WorkbenchShell's scrollable main area. Contained
  workbench views stay within that area and own their nested scroll regions.

  Page vertical rhythm is owned here: `pt-4 lg:pt-6` is the nav → page header
  spacing (16px / 24px) and the default `gap-6` is the page header → body
  spacing (24px at every width). Page headers carry no vertical padding of
  their own: PageToolbar is a fixed 40px band (36px controls, 2px badge
  overhang), DetailSummary sizes to its content, and custom page headers use
  the same band contract. Spacing is measured on the band, never on the
  tallest control, so 32px and 36px controls keep one rhythm. Contained
  consoles that render their own flex column mirror the same `gap-6` between
  toolbar and body.
-->
<div
  class={frameClass}
  data-slot="page-stack"
  data-scroll={overflow}
  data-bleed={bleed ? '' : undefined}
  data-window-drag-controls
>
  <div class="page-stack-drag-band" data-window-drag aria-hidden="true"></div>
  {@render children?.()}
</div>
