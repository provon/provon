<script lang="ts">
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import { Button } from '$lib/components/ui/button';
  import { apiClient } from '$lib/api/browser-client';
  import { listPlaygroundTools } from '$lib/api/playground';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { AgentToolSnapshot } from '@provon/playground/playground';
  import ChatPlaygroundPage from '../../playground/components/ChatPlaygroundPage.svelte';
  import DecisionPlaygroundPage from '../../playground/components/DecisionPlaygroundPage.svelte';

  let {
    project,
    family,
    modelOptions,
    initialModel = null,
    connectedProviderCount = 0,
    gatewayEnabled = true,
    onBack,
    onSwitchFamily,
  }: {
    /** Project that hosts the Playground APIs. */
    project: { id: string; slug: string };
    family: 'chat' | 'decision';
    /** Already-loaded manifest options from the Models section (no duplicate fetch). */
    modelOptions: GatewayModelOption[];
    initialModel?: string | null;
    connectedProviderCount?: number;
    gatewayEnabled?: boolean;
    onBack: () => void;
    /** Switch Chat/Decision inside the overlay instead of navigating to a full page. */
    onSwitchFamily?: (family: 'chat' | 'decision') => void;
  } = $props();

  // The console renders immediately; tools enrich the tool picker once they arrive.
  let tools = $state<AgentToolSnapshot[]>([]);
  let toolEpoch = $state(0);

  // Tools are optional enrichment; load them after first paint so the console is immediate.
  $effect(() => {
    void project.id;
    void loadTools();
  });

  async function loadTools(): Promise<void> {
    if (family === 'decision') return;
    const client = apiClient.withProject(project.id);
    // Never block the console on the tools catalog; fall back to no tools after a short wait.
    const timeout = new Promise<{ tools: AgentToolSnapshot[] }>((resolve) =>
      setTimeout(() => resolve({ tools: [] }), 4000),
    );
    try {
      const result = await Promise.race([
        listPlaygroundTools(client).catch(() => ({ tools: [] })),
        timeout,
      ]);
      if (result.tools.length > 0) {
        tools = result.tools;
        // ChatPlaygroundPage captures tools at init; remount once real tools arrive.
        toolEpoch += 1;
      }
    } catch {
      // Tools are optional for the core chat trial.
    }
  }
</script>

<div class="flex min-h-0 flex-1 flex-col">
  <div class="mb-3 flex shrink-0 items-center gap-2">
    <Button
      type="button"
      variant="ghost"
      size="icon"
      class="size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      aria-label="Back to models"
      onclick={onBack}
    >
      <ChevronLeft class="size-4" />
    </Button>
    <h2 class="text-subhead font-medium">
      {family === 'decision' ? 'Decision playground' : 'Chat playground'}
    </h2>
  </div>

  {#if family === 'decision'}
    <div class="flex min-h-0 flex-1 flex-col">
      <DecisionPlaygroundPage
        data={{
          projectId: project.id,
          projectSlug: project.slug,
          modelOptions,
          prefillModel: initialModel,
        }}
        onModeChange={(next) => onSwitchFamily?.(next)}
      />
    </div>
  {:else}
    <div class="flex min-h-0 flex-1 flex-col">
      {#key toolEpoch}
        <ChatPlaygroundPage
          data={{
            projectId: project.id,
            projectSlug: project.slug,
            modelOptions,
            connectedProviderCount,
            tools,
            catalog: [],
            gatewayEnabled,
            prefillModel: initialModel,
            prefillTools: [],
            prefillPrompt: null,
          }}
          onModeChange={(next) => onSwitchFamily?.(next)}
        />
      {/key}
    </div>
  {/if}
</div>
