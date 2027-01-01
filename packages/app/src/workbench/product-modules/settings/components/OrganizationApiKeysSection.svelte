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

  let { organization }: { organization: { id: string; name: string } } = $props();

  let state = $state<LoadState>({ status: 'loading' });
  let requestToken = 0;

  async function load(organizationId: string, organizationName: string): Promise<void> {
    const token = ++requestToken;
    state = { status: 'loading' };
    try {
      const data = await loadApiKeysPanelData(apiClient.withOrganization(organizationId), {
        id: organizationId,
        name: organizationName,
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
      const data = await loadApiKeysPanelData(apiClient.withOrganization(organization.id), {
        id: organization.id,
        name: organization.name,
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
    void organization.id;
    void organization.name;
    void load(organization.id, organization.name);
  });
</script>

<svelte:head>
  <title>API keys · Settings · Provon</title>
</svelte:head>

<SettingsSection
  title="API keys"
  description="Create, limit, and revoke organization keys for the SDK, CLI, and agent hooks."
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
        onclick={() => void load(organization.id, organization.name)}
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
