<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
  import McpAccessRulesSection from './McpAccessRulesSection.svelte';
  import McpAccessRulesAdapter from './McpAccessRulesAdapter.svelte';
  import McpConnectionController from './McpConnectionController.svelte';
  import McpSetupStrip from './McpSetupStrip.svelte';
  import McpSummaryAdapter from './McpSummaryAdapter.svelte';
  import McpToolsCardAdapter from './McpToolsCardAdapter.svelte';
  import McpCredentialsCard from './McpCredentialsCard.svelte';
  import McpSummary from './McpSummary.svelte';
  import McpToolsCard from './McpToolsCard.svelte';
  import McpUsageActions from './McpUsageActions.svelte';
  import type { McpDetailData } from './mcp-detail-data';
  import {
    mcpServerDisplayName,
    mcpToolDetailsView,
  } from '../mcp-view-model';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

  let { data } = $props<{ data: McpDetailData }>();

  const title = $derived(
    data.kind === 'built_in' ? data.mcp.label : mcpServerDisplayName(data.server),
  );
  const canManage = $derived(data.project.role === 'OWNER' || data.project.role === 'ADMIN');

  const builtInToolRows = $derived(
    data.kind === 'built_in'
      ? data.tools.map((tool: McpCatalogToolView) => mcpToolDetailsView(tool))
      : [],
  );

  $effect(() => {
    setPageBreadcrumb({ label: title, pathname: page.url.pathname });
  });

  // The project list deep-links to #tools / #access. The detail renders after
  // its client-side load, so the browser's initial hash scroll happens too early.
  $effect(() => {
    const hash = page.url.hash;
    if (!hash) return;
    requestAnimationFrame(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
    });
  });

  onDestroy(() => setPageBreadcrumb(null));
</script>

<svelte:head>
  <title>{title} · MCP gateway · Provon</title>
</svelte:head>

{#if data.kind === 'built_in'}
  <McpSummary title={data.mcp.label} backHref={workspaceProjectRoutes.mcp(data.projectSlug)}>
    {#snippet icon()}
      <img class="size-5" src={data.mcp.iconHref} alt="" aria-hidden="true" />
    {/snippet}
    {#snippet metadata()}
      <span class="inline-flex shrink-0 items-center gap-1.5">
        <span class="size-1.5 rounded-full bg-success"></span>
        Available
      </span>
      <span aria-hidden="true">·</span>
      <span class="shrink-0">Built-in · Provon hosted</span>
      <span aria-hidden="true">·</span>
      <span class="min-w-0 truncate max-w-96">{data.mcp.description}</span>
    {/snippet}
    {#snippet actions()}
      <McpUsageActions
        projectSlug={data.projectSlug}
        mcpLabel={data.mcp.label}
        mcpConfigName={data.mcp.id}
        tools={data.tools.map((tool: McpCatalogToolView) => ({
          name: tool.normalizedToolName,
          title: tool.title.trim() || tool.normalizedToolName,
          description: tool.description,
        }))}
        ready={data.tools.length > 0}
        blockedTitle="No tools are available yet"
        blockedDescription="This MCP needs at least one registered tool before it can be used."
      />
    {/snippet}
  </McpSummary>
  <McpToolsCard
    tools={builtInToolRows}
    meta={`${data.tools.length} ${data.tools.length === 1 ? 'tool' : 'tools'}`}
    emptyTitle="No tools"
    emptyDescription="This MCP has no registered tools."
  />
  <McpAccessRulesSection
    projectId={data.project.id}
    mcpLabel={data.mcp.label}
    policies={data.policies}
    toolNames={data.tools.map((tool: McpCatalogToolView) => tool.normalizedToolName)}
    {canManage}
  />
{:else}
  <McpConnectionController {data}>
    <McpSummaryAdapter />
    <McpSetupStrip />
    <McpCredentialsCard />
    <McpToolsCardAdapter />
    <McpAccessRulesAdapter />
  </McpConnectionController>
{/if}
