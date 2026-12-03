<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import ChatPlaygroundColumn from './ChatPlaygroundColumn.svelte';
  import ChatPlaygroundToolbar from './ChatPlaygroundToolbar.svelte';
  import ComparisonComposer from './ComparisonComposer.svelte';
  import { createChatPlaygroundState, type ChatPlaygroundState } from '../client/chat-playground-state.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { AgentToolSnapshot } from '@provon/playground/playground';
  import type { McpCatalogToolView } from '@provon/mcp/catalog-view';

  interface Props {
    data: {
      projectId: string;
      projectSlug: string;
      modelOptions: GatewayModelOption[];
      tools: AgentToolSnapshot[];
      catalog: McpCatalogToolView[];
      gatewayEnabled: boolean;
      prefillModel: string | null;
      prefillTools: string[];
      prefillPrompt: string | null;
    };
  }

  let { data }: Props = $props();

  const initialModelOptions = untrack(() => data.modelOptions);
  const initialPrefillModel = untrack(() => data.prefillModel);
  const initialPrefillTools = untrack(() => data.prefillTools);
  const initialPrefillPrompt = untrack(() => data.prefillPrompt);
  const initialProjectSlug = untrack(() => data.projectSlug);
  const initialTools = untrack(() => data.tools);
  const initialCatalog = untrack(() => data.catalog);
  const initialGatewayEnabled = untrack(() => data.gatewayEnabled);

  const mcpHref = workspaceProjectRoutes.mcp(initialProjectSlug);

  const play: ChatPlaygroundState = createChatPlaygroundState(
    () => data.projectId,
    initialModelOptions,
    {
      initialModels: initialPrefillModel ? [initialPrefillModel] : undefined,
      initialPrompt: initialPrefillPrompt,
      initialEnabledToolNames: initialPrefillTools,
      tools: initialTools,
      catalog: initialCatalog,
      gatewayEnabled: initialGatewayEnabled,
    },
  );

  onMount(() => {
    setPageBreadcrumb({
      label: 'Chat playground',
      pathname: page.url.pathname,
    });
    return () => play.close();
  });

  onDestroy(() => {
    setPageBreadcrumb(null);
  });

  async function handleSend(content: string): Promise<void> {
    await play.sendMessage(content);
  }

  function handleRunAll(): void {
    for (const column of play.columns) {
      void play.executeColumn(column.localId);
    }
  }
</script>

<div class="flex min-h-0 flex-1 flex-col gap-6">
  <h1 class="sr-only">Chat playground</h1>

  <ChatPlaygroundToolbar
    {play}
    projectSlug={initialProjectSlug}
    {mcpHref}
    onRunAll={handleRunAll}
  />

  <div class="relative flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto pb-0.5">
    {#if play.columns.length === 0}
      <div
        class="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border"
      >
        <p class="text-body text-muted-foreground">Add a model to start comparing</p>
      </div>
    {:else}
      {#each play.columns as column (column.localId)}
        <div class="flex min-w-[320px] flex-1 flex-col">
          <ChatPlaygroundColumn
            {column}
            modelOptions={play.modelOptions}
            isRunning={play.runningColumnIds.has(column.localId)}
            streamedOutput={play.streamedOutputs[column.localId] ?? ''}
            error={play.columnErrors[column.localId] ?? null}
            metrics={play.columnMetrics[column.localId] ?? null}
            fastestDurationMs={play.fastestDurationMs}
            onModelChange={(model) => play.setColumnModel(column.localId, model)}
            onExecute={() => void play.executeColumn(column.localId)}
            onStop={() => play.stopColumn(column.localId)}
            onRemove={() => play.removeColumn(column.localId)}
            onRegenerate={() => void play.regenerateColumn(column.localId)}
            onDismissError={() => play.dismissColumnError(column.localId)}
            onUpdateMessages={(messages) => play.updateColumnMessages(column.localId, messages)}
          />
        </div>
      {/each}
    {/if}
  </div>

  <ComparisonComposer
    disabled={play.columns.length === 0}
    runCount={play.columns.length}
    onSend={handleSend}
  />
</div>
