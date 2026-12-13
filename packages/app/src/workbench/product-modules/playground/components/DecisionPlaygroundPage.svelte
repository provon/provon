<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { Button } from '$lib/components/ui/button';
  import { Kbd } from '$lib/components/ui/kbd';
  import { Label } from '$lib/components/ui/label';
  import { Segmented } from '$lib/components/ui/segmented';
  import { Textarea } from '$lib/components/ui/textarea';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { cn } from '$lib/utils';
  import PlaygroundModeSwitch from './PlaygroundModeSwitch.svelte';
  import DecisionQuestionsEditor from './DecisionQuestionsEditor.svelte';
  import DecisionResultPanel from './DecisionResultPanel.svelte';
  import {
    createDecisionPlaygroundState,
    type DecisionEditorMode,
    type DecisionPlaygroundState,
  } from '../client/decision-state.svelte';
  import { DECISION_EXAMPLE_GROUPS, DECISION_EXAMPLES } from '../client/decision-examples';
  import Loader2 from '@lucide/svelte/icons/loader-2';
  import Play from '@lucide/svelte/icons/play';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Square from '@lucide/svelte/icons/square';

  interface Props {
    data: {
      projectId: string;
      projectSlug: string;
      modelOptions: GatewayModelOption[];
      prefillModel?: string | null;
    };
    /** In-overlay embedding: switch Chat/Decision without leaving the Settings modal. */
    onModeChange?: (mode: 'chat' | 'decision') => void;
  }

  let { data, onModeChange }: Props = $props();

  const initialOptions = untrack(() => data.modelOptions);
  const initialProjectSlug = untrack(() => data.projectSlug);
  const initialPrefillModel = untrack(() => data.prefillModel);
  const providersHref = workspaceProjectRoutes.modelsDecision(initialProjectSlug);

  const play: DecisionPlaygroundState = createDecisionPlaygroundState(
    () => data.projectId,
    initialOptions,
    initialPrefillModel,
  );

  let editorView = $state<DecisionEditorMode>('form');
  $effect(() => {
    editorView = play.editorMode;
  });

  const editorOptions: ReadonlyArray<{ value: DecisionEditorMode; label: string }> = [
    { value: 'form', label: 'Form' },
    { value: 'json', label: 'JSON' },
  ];

  function changeEditorView(value: DecisionEditorMode): void {
    play.setEditorMode(value);
    editorView = play.editorMode;
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
    event.preventDefault();
    if (play.canRun) void play.run();
  }

  onMount(() => {
    setPageBreadcrumb({
      label: 'Decision playground',
      pathname: page.url.pathname,
    });
    return () => play.dispose();
  });

  onDestroy(() => {
    setPageBreadcrumb(null);
  });
</script>

<svelte:head>
  <title>Decision playground · Provon</title>
</svelte:head>

<svelte:window onkeydown={handleKeydown} />

<div class="@container flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto">
  <div class="flex min-h-10 shrink-0 items-center justify-between gap-3">
    <h1 class="sr-only">Decision playground</h1>
    <PlaygroundModeSwitch projectSlug={initialProjectSlug} mode="decision" {onModeChange} />
  </div>

  <section class="shrink-0 rounded-lg border border-border bg-card p-3">
    <h2 class="text-label font-medium">Examples</h2>
    <div class="mt-2 grid gap-x-4 gap-y-3 md:grid-cols-3">
      {#each DECISION_EXAMPLE_GROUPS as group (group.id)}
        <div class="space-y-1" role="radiogroup" aria-label={`${group.label} examples`}>
          <p class="px-2.5 text-caption font-medium text-muted-foreground">{group.label}</p>
          {#each DECISION_EXAMPLES.filter((example) => example.group === group.id) as example (example.id)}
            {@const selected = play.selectedExampleId === example.id}
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={play.running}
              onclick={() => play.selectExample(example.id)}
              class={cn(
                'flex h-8 w-full items-center gap-2 rounded-md border px-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                selected
                  ? 'border-border bg-muted/60'
                  : 'border-transparent hover:bg-muted/40',
              )}
            >
              <span
                class={cn(
                  'flex size-3.5 shrink-0 items-center justify-center rounded-full border',
                  selected ? 'border-foreground' : 'border-muted-foreground/50',
                )}
                aria-hidden="true"
              >
                {#if selected}
                  <span class="size-1.5 rounded-full bg-foreground"></span>
                {/if}
              </span>
              <span class="min-w-0 flex-1 truncate text-label {selected ? 'font-medium' : ''}">
                {example.label}
              </span>
            </button>
          {/each}
        </div>
      {/each}
    </div>
  </section>

  <div class="grid min-h-0 flex-none gap-3 @[46rem]:flex-1 @[46rem]:grid-cols-2">
    <section class="flex min-h-[320px] min-w-0 flex-col rounded-lg border border-border bg-card @[46rem]:min-h-0">
      <div class="flex h-10 shrink-0 items-center justify-between gap-2 px-3">
        <h2 class="text-label font-medium">Request</h2>
        <Segmented
          bind:value={editorView}
          options={editorOptions}
          ariaLabel="Request editor"
          onValueChange={changeEditorView}
        />
      </div>

      <div class="flex-1 space-y-4 overflow-visible p-3 @[46rem]:min-h-0 @[46rem]:overflow-y-auto">
        {#if play.editorMode === 'form'}
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground" for="decision-state">
              State
            </Label>
            <Textarea
              id="decision-state"
              value={play.stateText}
              oninput={(event) =>
                play.setStateText((event.target as HTMLTextAreaElement).value)}
              placeholder="Plain text, or JSON"
              class="min-h-24 text-body"
            />
          </div>

          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground">Questions</Label>
            <DecisionQuestionsEditor state={play} />
          </div>
        {:else}
          <div class="space-y-1.5">
            <Label class="text-caption font-medium text-muted-foreground" for="decision-body">
              Request body
            </Label>
            <Textarea
              id="decision-body"
              value={play.jsonText}
              oninput={(event) => play.setJsonText((event.target as HTMLTextAreaElement).value)}
              spellcheck="false"
              class="min-h-96 font-mono text-caption leading-5"
            />
            {#if play.editorNotice}
              <p class="text-caption text-muted-foreground">{play.editorNotice}</p>
            {/if}
          </div>
        {/if}
      </div>

      <div class="shrink-0 border-t border-border px-3 py-2.5">
        {#if play.activeError}
          <p class="mb-2 text-caption text-destructive" role="alert">{play.activeError}</p>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            class="h-8 gap-1.5"
            disabled={!play.selectedExampleId || play.running}
            onclick={() => play.resetExample()}
          >
            <RotateCcw class="size-3.5" />
            Reset example
          </Button>
          <div class="ml-auto flex items-center gap-1.5">
            {#if !play.hasReadyModel}
              <Button href={providersHref} variant="outline" size="sm" class="h-8">
                Open decision models
              </Button>
            {/if}
            <ModelSelect
              value={play.model}
              options={play.modelOptions}
              onValueChange={(value) => play.setModel(value)}
              manageHref={providersHref}
              disabled={play.running}
              class="w-48"
            />
            {#if play.running}
              <Button variant="outline" size="sm" class="h-8 gap-1.5" onclick={() => play.stop()}>
                <Square class="size-3" />
                Stop
              </Button>
            {/if}
            <Button
              size="sm"
              class="h-8 gap-1.5"
              disabled={!play.canRun}
              onclick={() => void play.run()}
            >
              {#if play.running}
                <Loader2 class="size-3.5 animate-spin" />
                Running
              {:else}
                <Play class="size-3.5" />
                Run decision
                <Kbd class="ml-0.5 bg-primary-foreground/20 text-primary-foreground">⌘⏎</Kbd>
              {/if}
            </Button>
          </div>
        </div>
      </div>
    </section>

    <DecisionResultPanel
      result={play.result}
      resultRaw={play.resultRaw}
      request={play.activeRequest}
      error={play.error}
      running={play.running}
      metrics={play.metrics}
    />
  </div>
</div>
