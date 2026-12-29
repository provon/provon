<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import X from '@lucide/svelte/icons/x';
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
  const view = $derived<TraceExplorerView | null>(stack[stack.length - 1] ?? null);
  const activeProjectId = $derived(explorer?.projectId ?? null);

  const viewKey = $derived.by(() => {
    if (!view || !explorer) return '';
    const base = explorer.generation;
    if (view.kind === 'list') return `list:${base}:${stack.length}`;
    if (view.kind === 'trace') {
      return `trace:${base}:${stack.length}:${view.trace.key}:${view.trace.traceId ?? ''}`;
    }
    return `user:${base}:${stack.length}:${view.userId}`;
  });

  const title = $derived.by(() => {
    if (!view) return '';
    if (view.kind === 'list') return 'Sessions';
    if (view.kind === 'trace') return 'Session';
    return 'User';
  });

  $effect(() => {
    if (!explorer) return;
    if (projectId && explorer.projectId !== projectId) {
      closeTraceExplorer();
    }
  });

  $effect(() => {
    if (!explorer) return;
    const id = explorer.projectId;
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

  function openTrace(trace: Extract<TraceExplorerView, { kind: 'trace' }>['trace']): void {
    pushTraceExplorerView({ kind: 'trace', trace, requestedView: 'trajectory' });
  }

  function openUser(userId: string): void {
    pushTraceExplorerView({ kind: 'user', userId });
  }

  function handleListFiltersChange(filters: TraceExplorerListFilters): void {
    updateTraceExplorerListFilters(stack.length - 1, filters);
  }
</script>

{#if explorer && view && activeProjectId}
  <ResizableDetailDrawer
    onClose={closeTraceExplorer}
    hideCloseButton={true}
    initialFocus="content"
    resizeHandleLabel="Resize sessions"
  >
    <div class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-card">
      {#if view.kind === 'trace'}
        <div class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          {#if stack.length > 1}
            <Button
              variant="ghost"
              size="icon"
              class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              onclick={popTraceExplorerView}
              aria-label="Back"
              title="Back"
            >
              <ArrowLeft class="size-4" />
            </Button>
          {/if}
          <span class="min-w-0 truncate text-subhead font-semibold text-foreground">{title}</span>
          <Button
            variant="ghost"
            size="icon"
            class="ml-auto size-7 shrink-0 text-muted-foreground hover:text-foreground"
            onclick={closeTraceExplorer}
            aria-label="Close sessions"
            title="Close"
          >
            <X class="size-4" />
          </Button>
        </div>
      {/if}

      <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
        {#key viewKey}
          {#if view.kind === 'list'}
            <TraceExplorerList
              projectId={activeProjectId}
              filters={view.filters}
              onOpenTrace={openTrace}
              onOpenUser={openUser}
              onClose={closeTraceExplorer}
              onFiltersChange={handleListFiltersChange}
            />
          {:else if view.kind === 'trace'}
            <TraceDetailPane
              projectId={activeProjectId}
              trace={view.trace}
              requestedView={view.requestedView ?? 'trajectory'}
              {providerCatalog}
              onOpenUser={openUser}
            />
          {:else}
            <UserDetailPane
              projectId={activeProjectId}
              userId={view.userId}
              user={view.user ?? null}
              onClose={closeTraceExplorer}
              onBack={stack.length > 1 ? popTraceExplorerView : null}
              onOpenTrace={openTrace}
            />
          {/if}
        {/key}
      </div>
    </div>
  </ResizableDetailDrawer>
{/if}
