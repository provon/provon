<script lang="ts">
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { workbenchHostCapabilities } from '$workbench/host';
  import McpPanel from '../../mcp/McpPanel.svelte';
  import McpDetailPanel from '../../mcp/components/McpDetailPanel.svelte';
  import type { McpDetailData } from '../../mcp/components/mcp-detail-data';
  import {
    loadMcpDetailData,
    loadMcpPanelData,
    type McpPanelData,
    type McpPanelProject,
  } from '../../mcp/mcp-panel-data';
  import {
    currentSettingsHref,
    navigateSettings,
    settingsHistoryHref,
  } from '../settings-url';

  type ListLoadState =
    | { status: 'loading' }
    | { status: 'ready'; data: McpPanelData }
    | { status: 'error'; message: string };

  type DetailLoadState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; data: McpDetailData }
    | { status: 'error'; message: string };

  type DetailFocus = 'tools' | 'access' | null;

  let { project }: { project: McpPanelProject } = $props();

  const mcpEnabled = workbenchHostCapabilities.mcp;
  const description =
    'Register MCP and OpenAPI tool servers with managed credentials and access policies.';

  // Shallow settings routing updates page.state but not SvelteKit's page.url, so
  // the canonical MCP URL (including ?attention=1) comes from the settings
  // history state, falling back to the live location on direct loads.
  const settingsHref = $derived(settingsHistoryHref() ?? currentSettingsHref());
  let attentionOnly = $state(
    untrack(() => {
      const href = settingsHistoryHref() ?? currentSettingsHref();
      return href
        ? new URL(href, 'http://settings.local').searchParams.get('attention') === '1'
        : false;
    }),
  );

  let loadState = $state<ListLoadState>({ status: 'loading' });
  let listToken = 0;

  let selected = $state<{ id: string; focus: DetailFocus } | null>(null);
  let detailState = $state<DetailLoadState>({ status: 'idle' });
  let detailToken = 0;

  function mcpHref(nextAttentionOnly: boolean): string {
    return workspaceProjectRoutes.mcp(
      project.slug,
      nextAttentionOnly ? { search: 'attention=1' } : undefined,
    );
  }

  $effect(() => {
    if (!mcpEnabled) return;
    const nextHref = mcpHref(attentionOnly);
    if (nextHref === settingsHref) return;
    navigateSettings(nextHref);
  });

  async function load(projectId: string, slug: string, name: string, role: string): Promise<void> {
    const token = ++listToken;
    loadState = { status: 'loading' };
    try {
      const data = await loadMcpPanelData(apiClient.withProject(projectId), {
        id: projectId,
        slug,
        name,
        role,
      });
      if (token === listToken) loadState = { status: 'ready', data };
    } catch (cause) {
      if (token !== listToken) return;
      loadState = {
        status: 'error',
        message: cause instanceof Error ? cause.message : 'Could not load MCP servers.',
      };
    }
  }

  // Mutations inside the panel call this to refresh the list without unmounting
  // the panel (open dialogs must survive).
  async function reloadList(): Promise<void> {
    const token = ++listToken;
    try {
      const data = await loadMcpPanelData(apiClient.withProject(project.id), project);
      if (token === listToken) loadState = { status: 'ready', data };
    } catch (cause) {
      if (token !== listToken) return;
      toast.error('Could not refresh MCP servers', {
        description: cause instanceof Error ? cause.message : 'An unexpected error occurred',
      });
    }
  }

  async function loadDetail(target: { id: string; focus: DetailFocus }): Promise<void> {
    const token = ++detailToken;
    detailState = { status: 'loading' };
    try {
      const data = await loadMcpDetailData(apiClient.withProject(project.id), project, target.id);
      if (token !== detailToken) return;
      if (!data) {
        detailState = { status: 'idle' };
        selected = null;
        toast.error('MCP is no longer available');
        return;
      }
      detailState = { status: 'ready', data };
    } catch (cause) {
      if (token !== detailToken) return;
      detailState = {
        status: 'error',
        message: cause instanceof Error ? cause.message : 'Could not load this MCP.',
      };
    }
  }

  async function reloadDetail(): Promise<void> {
    const current = selected;
    if (!current) return;
    const token = ++detailToken;
    try {
      const data = await loadMcpDetailData(apiClient.withProject(project.id), project, current.id);
      if (token !== detailToken) return;
      if (!data) {
        toast.error('MCP is no longer available');
        backToList();
        return;
      }
      detailState = { status: 'ready', data };
    } catch (cause) {
      if (token !== detailToken) return;
      toast.error('Could not refresh MCP', {
        description: cause instanceof Error ? cause.message : 'An unexpected error occurred',
      });
    }
  }

  function openDetail(id: string, focus: DetailFocus = null): void {
    const target = { id, focus };
    selected = target;
    void loadDetail(target);
  }

  function backToList(): void {
    detailToken += 1;
    selected = null;
    detailState = { status: 'idle' };
    void reloadList();
  }

  $effect(() => {
    if (!mcpEnabled) return;
    // Re-load whenever the scoped project changes.
    void project.id;
    void project.slug;
    void load(project.id, project.slug, project.name, project.role);
  });
</script>

<svelte:head>
  <title>MCP · Settings · Provon</title>
</svelte:head>

{#if !mcpEnabled}
  <SettingsSection title="MCP" {description}>
    <div
      class="rounded-2xl border border-border/70 bg-muted/20 p-6 text-label text-muted-foreground"
      role="status"
    >
      MCP is not available on this host.
    </div>
  </SettingsSection>
{:else if selected}
  <div class="mx-auto w-full max-w-[720px]">
    {#if detailState.status === 'loading' || detailState.status === 'idle'}
      <div class="space-y-4" aria-label="Loading MCP">
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-28 w-full rounded-2xl" />
        <Skeleton class="h-48 w-full rounded-2xl" />
      </div>
    {:else if detailState.status === 'error'}
      <div
        class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
        role="alert"
      >
        <p class="m-0 text-body font-medium text-destructive">MCP could not be loaded</p>
        <p class="m-0 text-label text-muted-foreground">{detailState.message}</p>
        <div class="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onclick={() => selected && void loadDetail(selected)}
          >
            Try again
          </Button>
          <Button type="button" variant="ghost" size="sm" onclick={backToList}>
            Back to MCP
          </Button>
        </div>
      </div>
    {:else}
      <McpDetailPanel
        data={detailState.data}
        focusSection={selected.focus}
        onBack={backToList}
        onReload={reloadDetail}
        onDeleted={backToList}
      />
    {/if}
  </div>
{:else}
  <SettingsSection title="MCP" {description}>
    {#if loadState.status === 'loading'}
      <div class="space-y-4" aria-label="Loading MCP">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-40 w-full rounded-2xl" />
      </div>
    {:else if loadState.status === 'error'}
      <div
        class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
        role="alert"
      >
        <p class="m-0 text-body font-medium text-destructive">MCP could not be loaded</p>
        <p class="m-0 text-label text-muted-foreground">{loadState.message}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onclick={() => void load(project.id, project.slug, project.name, project.role)}
        >
          Try again
        </Button>
      </div>
    {:else}
      <McpPanel
        data={loadState.data}
        {attentionOnly}
        onAttentionChange={(next) => (attentionOnly = next)}
        onReload={reloadList}
        onOpenServer={(serverId, focus) => openDetail(serverId, focus ?? null)}
        onOpenBuiltIn={(mcpId) => openDetail(mcpId)}
      />
    {/if}
  </SettingsSection>
{/if}
