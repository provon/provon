<script lang="ts">
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import ApiKeysPanel from '../../api-keys/ApiKeysPanel.svelte';
  import {
    loadApiKeysPanelData,
    type ApiKeysPanelData,
  } from '../../api-keys/api-keys-panel-data';

  type LoadState =
    | { status: 'loading' }
    | { status: 'ready'; data: ApiKeysPanelData }
    | { status: 'error'; message: string };

  let { project }: { project: { id: string; name: string } } = $props();

  let state = $state<LoadState>({ status: 'loading' });
  let requestToken = 0;

  async function load(projectId: string, projectName: string): Promise<void> {
    const token = ++requestToken;
    state = { status: 'loading' };
    try {
      const data = await loadApiKeysPanelData(apiClient.withProject(projectId), {
        id: projectId,
        name: projectName,
      });
      if (token === requestToken) state = { status: 'ready', data };
    } catch (cause) {
      if (token !== requestToken) return;
      state = {
        status: 'error',
        message: cause instanceof Error ? cause.message : 'Could not load API keys.',
      };
    }
  }

  // Mutations inside the panel call this to refresh the list without unmounting
  // the panel (open dialogs and one-time secret reveals must survive).
  async function reload(): Promise<void> {
    const token = ++requestToken;
    try {
      const data = await loadApiKeysPanelData(apiClient.withProject(project.id), {
        id: project.id,
        name: project.name,
      });
      if (token === requestToken) state = { status: 'ready', data };
    } catch (cause) {
      if (token !== requestToken) return;
      toast.error('Could not refresh API keys', {
        description: cause instanceof Error ? cause.message : 'An unexpected error occurred',
      });
    }
  }

  $effect(() => {
    void project.id;
    void project.name;
    void load(project.id, project.name);
  });
</script>

<svelte:head>
  <title>API keys · Settings · Provon</title>
</svelte:head>

<SettingsSection
  title="API keys"
  description="Create, limit, and revoke keys for the SDK, CLI, and agent hooks."
  class="min-h-0 flex-1"
>
  {#if state.status === 'loading'}
    <div class="space-y-4" aria-label="Loading API keys">
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-40 w-full rounded-2xl" />
    </div>
  {:else if state.status === 'error'}
    <div
      class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
      role="alert"
    >
      <p class="m-0 text-body font-medium text-destructive">API keys could not be loaded</p>
      <p class="m-0 text-label text-muted-foreground">{state.message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onclick={() => void load(project.id, project.name)}
      >
        Try again
      </Button>
    </div>
  {:else}
    <div class="flex min-h-0 flex-1 flex-col">
      <ApiKeysPanel data={state.data} onReload={reload} />
    </div>
  {/if}
</SettingsSection>
