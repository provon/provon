<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { page } from '$app/state';
  import { Button } from '$lib/components/ui/button';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import ChatPlaygroundColumn from './ChatPlaygroundColumn.svelte';
  import ChatPlaygroundToolbar from './ChatPlaygroundToolbar.svelte';
  import ComparisonComposer from './ComparisonComposer.svelte';
  import AddModelPopover from './AddModelPopover.svelte';
  import { createChatPlaygroundState, type ChatPlaygroundState } from '../client/chat-playground-state.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { AgentToolSnapshot } from '@provon/playground/playground';
  import type { McpCatalogToolView } from '@provon/mcp/catalog-view';

  interface Props {
    data: {
      projectId: string;
      projectSlug: string;
      modelOptions: GatewayModelOption[];
      connectedProviderCount?: number;
      tools: AgentToolSnapshot[];
      catalog: McpCatalogToolView[];
      gatewayEnabled: boolean;
      prefillModel: string | null;
      prefillTools: string[];
      prefillPrompt: string | null;
    };
    /** In-overlay embedding: switch Chat/Decision without leaving the Settings modal. */
    onModeChange?: (mode: 'chat' | 'decision') => void;
  }

  let { data, onModeChange }: Props = $props();

  const initialModelOptions = untrack(() => data.modelOptions);
  const initialPrefillModel = untrack(() => data.prefillModel);
  const initialPrefillTools = untrack(() => data.prefillTools);
  const initialPrefillPrompt = untrack(() => data.prefillPrompt);
  const initialProjectSlug = untrack(() => data.projectSlug);
  const initialTools = untrack(() => data.tools);
  const initialCatalog = untrack(() => data.catalog);
  const initialGatewayEnabled = untrack(() => data.gatewayEnabled);

  const mcpHref = workspaceProjectRoutes.mcp(initialProjectSlug);
  const providersHref = workspaceProjectRoutes.models(initialProjectSlug);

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

  const hasRunnableModels = $derived(
    play.modelOptions.some((option) => option.status === 'ready'),
  );
  const hasConnectedProvider = $derived(
    (data.connectedProviderCount ?? 0) > 0 ||
      play.modelOptions.some((option) => option.source === 'provider-key-binding'),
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

  function addModel(model: string): void {
    play.addColumn(model);
    toast.success('Model added');
  }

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
    {onModeChange}
    onRunAll={handleRunAll}
    onAddModel={addModel}
  />

  <div class="relative flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto pb-0.5">
    {#if play.columns.length === 0}
      <div
        class="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border"
      >
        <p class="text-body text-muted-foreground">
          {#if hasRunnableModels}
            Add a model to start comparing
          {:else if hasConnectedProvider}
            Add a chat model with streaming to start comparing
          {:else}
            Connect a provider to start comparing
          {/if}
        </p>
        {#if hasRunnableModels && play.canAddColumn}
          <AddModelPopover
            modelOptions={play.modelOptions}
            triggerVariant="default"
            triggerClass="h-9 gap-1.5 rounded-full px-4"
            onAdd={addModel}
          />
        {:else}
          <Button size="sm" href={providersHref}>
            {hasConnectedProvider ? 'Add a model' : 'Connect a provider'}
          </Button>
        {/if}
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

  {#if play.columns.length > 0}
    <ComparisonComposer
      runCount={play.columns.length}
      onSend={handleSend}
    />
  {/if}
</div>
