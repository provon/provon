<script lang="ts">
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { getGatewayProviderCatalog } from '$lib/api/gateway';
  import {
    EMPTY_GATEWAY_PROVIDER_CATALOG,
    type GatewayProviderCatalog,
  } from '$lib/gateway/provider-catalog';
  import {
    closeTraceExplorer,
    popTraceExplorerView,
    pushTraceExplorerView,
    traceExplorer,
    updateTraceExplorerListFilters,
    type TraceExplorerListFilters,
    type TraceExplorerView,
  } from '$lib/observability/trace-explorer.svelte';
  import TraceExplorerList from './TraceExplorerList.svelte';
  import TraceDetailPane from './traces/TraceDetailPane.svelte';
  import UserDetailPane from './users/UserDetailPane.svelte';

  let { projectId }: { projectId: string | null } = $props();

  let providerCatalog = $state<GatewayProviderCatalog>(EMPTY_GATEWAY_PROVIDER_CATALOG);

  const explorer = $derived(traceExplorer.current);
  const stack = $derived(explorer?.stack ?? []);
  const activeProjectId = $derived(explorer?.projectId ?? null);

  function layerKey(entry: TraceExplorerView, index: number, generation: number): string {
    if (entry.kind === 'list') return `${generation}:${index}:list`;
    if (entry.kind === 'conversation') {
      return `${generation}:${index}:conversation:${entry.conversationId}`;
    }
    if (entry.kind === 'trace') {
      return `${generation}:${index}:trace:${entry.trace.key}:${entry.trace.traceId ?? ''}`;
    }
    return `${generation}:${index}:user:${entry.userId}`;
  }

  function resizeHandleLabelFor(entry: TraceExplorerView): string {
    if (entry.kind === 'list') return 'Resize sessions';
    if (entry.kind === 'user') return 'Resize user detail';
    return 'Resize session detail';
  }

  $effect(() => {
    if (!explorer) return;
    if (projectId && explorer.projectId !== projectId) {
      closeTraceExplorer();
    }
  });

  $effect(() => {
    const id = activeProjectId;
    if (!id) return;
    const controller = new AbortController();
    providerCatalog = EMPTY_GATEWAY_PROVIDER_CATALOG;
    void getGatewayProviderCatalog(apiClient.withProject(id), controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) providerCatalog = catalog;
      },
      () => {},
    );
    return () => controller.abort();
  });

  function openConversation(conversationId: string): void {
    if (!conversationId) return;
    pushTraceExplorerView({ kind: 'conversation', conversationId, requestedView: 'trajectory' });
  }

  function openUser(userId: string): void {
    pushTraceExplorerView({ kind: 'user', userId });
  }

  function handleListFiltersChange(index: number, filters: TraceExplorerListFilters): void {
    updateTraceExplorerListFilters(index, filters);
  }

  function closeLayer(index: number): void {
    if (index === 0) {
      closeTraceExplorer();
      return;
    }
    popTraceExplorerView();
  }
</script>

{#if explorer && activeProjectId && stack.length > 0}
  {#each stack as entry, index (layerKey(entry, index, explorer.generation))}
    {@const isTop = index === stack.length - 1}
    <ResizableDetailDrawer
      onClose={() => closeLayer(index)}
      hideCloseButton={true}
      initialFocus="content"
      resizeHandleLabel={resizeHandleLabelFor(entry)}
    >
      <div
        class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card"
        inert={!isTop}
      >
        <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
          {#if entry.kind === 'list'}
            <TraceExplorerList
              projectId={activeProjectId}
              filters={entry.filters}
              onOpenConversation={openConversation}
              onOpenUser={openUser}
              onClose={closeTraceExplorer}
              onFiltersChange={(filters) => handleListFiltersChange(index, filters)}
            />
          {:else if entry.kind === 'conversation'}
            <TraceDetailPane
              projectId={activeProjectId}
              conversationId={entry.conversationId}
              requestedView={entry.requestedView ?? 'trajectory'}
              {providerCatalog}
              onClose={() => closeLayer(index)}
              onOpenUser={openUser}
            />
          {:else if entry.kind === 'trace'}
            <TraceDetailPane
              projectId={activeProjectId}
              trace={entry.trace}
              requestedView={entry.requestedView ?? 'trajectory'}
              {providerCatalog}
              onClose={() => closeLayer(index)}
              onOpenUser={openUser}
            />
          {:else}
            <UserDetailPane
              projectId={activeProjectId}
              userId={entry.userId}
              user={entry.user ?? null}
              onClose={() => closeLayer(index)}
              onBack={index > 0 ? popTraceExplorerView : null}
              onOpenConversation={openConversation}
            />
          {/if}
        </div>
      </div>
    </ResizableDetailDrawer>
  {/each}
{/if}
