<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    createCartesianChartLayout,
    type CartesianChartLayout,
    type CartesianChartLayoutOptions,
  } from './cartesian-chart-layout';

  type LayoutOptions = Omit<CartesianChartLayoutOptions, 'containerWidth' | 'measureText'>;

  let {
    horizontalAxis,
    verticalAxis,
    top,
    bottom,
    minPlotWidth,
    axisGap,
    edgeGap,
    children,
  } = $props<LayoutOptions & { children: Snippet<[CartesianChartLayout]> }>();

  let container: HTMLElement | null = $state(null);
  let containerWidth = $state(0);

  const layout = $derived(
    createCartesianChartLayout({
      containerWidth,
      horizontalAxis,
      verticalAxis,
      top,
      bottom,
      minPlotWidth,
      axisGap,
      edgeGap,
    }),
  );

  $effect(() => {
    const element = container;
    if (!element) return;

    const updateWidth = () => {
      containerWidth = element.clientWidth;
    };

    updateWidth();
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateWidth);
    resizeObserver?.observe(element);

    return () => resizeObserver?.disconnect();
  });
</script>

<div bind:this={container} class="w-full min-w-0" data-responsive-cartesian-chart="">
  {@render children(layout)}
</div>
