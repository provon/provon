<script lang="ts">
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import MemoryPanel from '../../memory/MemoryPanel.svelte';
  import {
    loadMemoryPanelData,
    type MemoryPanelData,
  } from '../../memory/memory-panel-data';
  import {
    parseStatusTab,
    statusUrlValue,
    type MemoryStatusTab,
  } from '../../memory/memory-grouping';
  import {
    currentSettingsHref,
    navigateSettings,
    settingsHistoryHref,
  } from '../settings-url';

  type LoadState =
    | { status: 'loading' }
    | { status: 'ready'; data: MemoryPanelData }
    | { status: 'error'; message: string };

  let { organization }: { organization: { id: string; slug: string } } = $props();

  let loadState = $state<LoadState>({ status: 'loading' });
  let requestToken = 0;

  // Shallow settings routing updates page.state but not SvelteKit's page.url, so
  // the canonical Memories URL (including ?q and ?status) comes from the settings
  // history state, falling back to the live location on direct loads.
  const settingsHref = $derived(settingsHistoryHref() ?? currentSettingsHref());
  let query = $state(
    untrack(() => {
      const href = settingsHistoryHref() ?? currentSettingsHref();
      return href ? (new URL(href, 'http://settings.local').searchParams.get('q') ?? '') : '';
    }),
  );
  let status = $state<MemoryStatusTab>(
    untrack(() => {
      const href = settingsHistoryHref() ?? currentSettingsHref();
      return href
        ? parseStatusTab(new URL(href, 'http://settings.local').searchParams)
        : 'active';
    }),
  );

  function memoriesHref(nextQuery: string, nextStatus: MemoryStatusTab): string {
    const params = new URLSearchParams();
    if (nextQuery.trim()) params.set('q', nextQuery);
    const statusValue = statusUrlValue(nextStatus);
    if (statusValue) params.set('status', statusValue);
    const search = params.toString();
    return workspaceOrganizationRoutes.memories(organization.slug, search ? { search } : undefined);
  }

  function openExtractionRules(): void {
    navigateSettings(workspaceOrganizationRoutes.rules(organization.slug, { family: 'learn' }));
  }

  async function load(organizationId: string): Promise<void> {
    const token = ++requestToken;
    loadState = { status: 'loading' };
    try {
      const data = await loadMemoryPanelData(apiClient.withOrganization(organizationId), { id: organizationId });
      if (token === requestToken) loadState = { status: 'ready', data };
    } catch (cause) {
      if (token !== requestToken) return;
      loadState = {
        status: 'error',
        message: cause instanceof Error ? cause.message : 'Could not load memories.',
      };
    }
  }

  // Mutations inside the panel call this to refresh the list without unmounting
  // the panel (open dialogs and in-progress edits must survive).
  async function reload(): Promise<void> {
    const token = ++requestToken;
    try {
      const data = await loadMemoryPanelData(apiClient.withOrganization(organization.id), {
        id: organization.id,
      });
      if (token === requestToken) loadState = { status: 'ready', data };
    } catch (cause) {
      if (token !== requestToken) return;
      toast.error('Could not refresh memories', {
        description: cause instanceof Error ? cause.message : 'An unexpected error occurred',
      });
    }
  }

  $effect(() => {
    const nextHref = memoriesHref(query, status);
    if (nextHref === settingsHref) return;
    navigateSettings(nextHref);
  });

  $effect(() => {
    void organization.id;
    void load(organization.id);
  });
</script>

<svelte:head>
  <title>Memories · Settings · Provon</title>
</svelte:head>

<SettingsSection
  title="Memories"
  description="Durable facts and preferences for this organization. Project-scoped memories stay isolated to their project."
  class="min-h-0 flex-1"
>
  {#if loadState.status === 'loading'}
    <div class="space-y-4" aria-label="Loading memories">
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-40 w-full rounded-2xl" />
    </div>
  {:else if loadState.status === 'error'}
    <div
      class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
      role="alert"
    >
      <p class="m-0 text-body font-medium text-destructive">Memories could not be loaded</p>
      <p class="m-0 text-label text-muted-foreground">{loadState.message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onclick={() => void load(organization.id)}
      >
        Try again
      </Button>
    </div>
  {:else}
    <div class="flex min-h-0 flex-1 flex-col">
      <MemoryPanel
        data={loadState.data}
        bind:query
        bind:status
        onReload={reload}
        onOpenExtractionRules={openExtractionRules}
      />
    </div>
  {/if}
</SettingsSection>
