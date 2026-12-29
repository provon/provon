<script lang="ts">
  import type { Component } from 'svelte';
  import type { LucideProps } from '@lucide/svelte';
  import Activity from '@lucide/svelte/icons/activity';
  import Bot from '@lucide/svelte/icons/bot';
  import Layers from '@lucide/svelte/icons/layers';
  import Server from '@lucide/svelte/icons/server';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Spline from '@lucide/svelte/icons/spline';
  import Waypoints from '@lucide/svelte/icons/waypoints';
  import { Button } from '$lib/components/ui/button';
  import { workbenchHostCapabilities } from '$workbench/host';
  import { openTraceExplorerList } from '$lib/observability/trace-explorer.svelte';
  import type { DashboardSystemMapState } from '../dashboard-system-map.svelte';
  import {
    buildSystemMapNodes,
    type SystemMapNode,
    type SystemMapTone,
  } from './system-map-model';
  import { systemTopologyHref } from './system-topology-navigation';

  let { projectId = '', projectSlug, state, onRetry } = $props<{
    projectId?: string;
    projectSlug: string;
    state: DashboardSystemMapState;
    onRetry: () => void;
  }>();

  interface PositionedNode {
    node: SystemMapNode;
    x: number;
    y: number;
    w: number;
    h: number;
    icon: Component<LucideProps>;
  }

  const instanceId = $props.id();
  const arrowId = `${instanceId}-topology-arrow`;
  const model = $derived.by(() =>
    state.status === 'ready'
      ? buildSystemMapNodes({ topology: state.data.topology, pulse: state.data.pulse })
      : null,
  );
  const refreshing = $derived(state.status === 'ready' && state.refreshing);
  const mcpEnabled = $derived(workbenchHostCapabilities.mcp);

  const nodes = $derived.by((): PositionedNode[] => {
    if (!model) return [];
    const list: PositionedNode[] = [
      { node: model.app, x: 30, y: 120, w: 148, h: 104, icon: Bot },
      { node: model.gateway, x: 248, y: 120, w: 186, h: 104, icon: Server },
      { node: model.guardrails, x: 266, y: 8, w: 150, h: 76, icon: ShieldCheck },
      { node: model.routing, x: 480, y: 134, w: 132, h: 76, icon: Spline },
      { node: model.providers, x: 688, y: 120, w: 172, h: 104, icon: Layers },
      { node: model.capture, x: 258, y: 256, w: 166, h: 76, icon: Activity },
    ];
    if (mcpEnabled) list.push({ node: model.mcp, x: 520, y: 256, w: 150, h: 76, icon: Waypoints });
    return list;
  });

  const summary = $derived(nodes.map(({ node }) => `${node.title}: ${node.status}`).join('. '));

  const toneDotClass: Record<SystemMapTone, string> = {
    healthy: 'bg-success',
    attention: 'bg-warning',
    inactive: 'bg-muted-foreground/30',
  };
</script>

{#snippet nodeBody(node: SystemMapNode, Icon: Component<LucideProps>)}
  <span class="absolute left-2 top-2 size-1.5 rounded-full {toneDotClass[node.tone]}" aria-hidden="true"></span>
  <Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  <span class="text-label font-semibold leading-tight">{node.title}</span>
  <span class="max-w-full text-micro leading-tight text-muted-foreground">{node.status}</span>
{/snippet}

{#if state.status === 'loading'}
  <div class="flex h-full items-center justify-center text-caption text-muted-foreground" role="status">Loading topology…</div>
{:else if state.status === 'error'}
  <div class="flex h-full flex-col items-center justify-center gap-2 text-center">
    <p class="text-caption text-muted-foreground" role="alert">{state.error}</p>
    <Button variant="outline" size="sm" onclick={onRetry}>Retry</Button>
  </div>
{:else}
  <p class="sr-only">{summary}</p>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard focus enables scrolling the diagram with arrow keys.) -->
  <div
    class="topology-scroll h-full min-h-0 w-full overflow-auto"
    role="region"
    aria-label="API system topology"
    aria-busy={refreshing}
    tabindex="0"
  >
    <div class="topology-graph relative mx-auto">
      <svg viewBox="0 0 1000 340" class="block h-full w-full text-muted-foreground" role="presentation" aria-hidden="true">
        <defs>
          <marker id={arrowId} markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto">
            <path d="M0,0 L8,4 L0,8 Z" fill="currentColor" />
          </marker>
        </defs>
        <g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="butt">
          <path d="M180 172 L248 172" marker-end={`url(#${arrowId})`} />
          <path d="M436 172 L480 172" marker-end={`url(#${arrowId})`} />
          <path d="M614 172 L688 172" marker-end={`url(#${arrowId})`} />
          <path d="M341 86 L341 120" stroke-dasharray="4 4" marker-end={`url(#${arrowId})`} />
          <path d="M341 226 L341 256" stroke-dasharray="4 4" marker-end={`url(#${arrowId})`} />
          {#if mcpEnabled}
            <path d="M420 224 C420 258 472 294 520 294" stroke-dasharray="4 4" marker-end={`url(#${arrowId})`} />
          {/if}
        </g>
      </svg>
      <div class="pointer-events-none absolute inset-0">
        {#each nodes as { node, x, y, w, h, icon } (node.key)}
          {@const style = `left:${x / 10}%;top:${y / 3.4}%;width:${w / 10}%;height:${h / 3.4}%;`}
          {@const box = 'pointer-events-auto absolute flex flex-col items-center justify-center gap-1 rounded-lg border border-border bg-card px-2 text-center shadow-none'}
          {#if node.destination === 'traces'}
            <button
              type="button"
              class="{box} transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              {style}
              aria-label={`${node.title} — ${node.status}`}
              onclick={() => openTraceExplorerList(projectId || projectSlug)}
            >
              {@render nodeBody(node, icon)}
            </button>
          {:else if node.destination}
            <a
              href={systemTopologyHref(projectSlug, node.destination)}
              class="{box} transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              {style}
              aria-label={`${node.title} — ${node.status}`}
            >
              {@render nodeBody(node, icon)}
            </a>
          {:else}
            <div class={box} {style}>
              {@render nodeBody(node, icon)}
            </div>
          {/if}
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .topology-graph {
    width: 100%;
    min-width: 860px;
    max-width: 960px;
    aspect-ratio: 1000 / 340;
  }
</style>
