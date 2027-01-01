<script lang="ts">
  import { tick } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Search from '@lucide/svelte/icons/search';
  import type { TaskRunSelection, TaskRunnerView } from '@provon/tasks/tasks';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import AgentIcon from './AgentIcon.svelte';
  import { taskModelSelection, taskRunModelOptions } from './task-composer-selection';

  let {
    runners,
    selection,
    disabled = false,
    allowDefaults = false,
    onSelect,
    onOpen,
  }: {
    runners: readonly TaskRunnerView[];
    selection: TaskRunSelection;
    disabled?: boolean;
    allowDefaults?: boolean;
    onSelect: (selection: TaskRunSelection) => void;
    onOpen?: () => Promise<void>;
  } = $props();

  const pickerId = $props.id();
  const optionsId = `${pickerId}-models`;
  let open = $state(false);
  let query = $state('');
  let activeIndex = $state(0);
  let searchInput = $state<HTMLInputElement | null>(null);
  let modelOptions = $state<HTMLDivElement | null>(null);

  const runner = $derived(runners.find((candidate) => candidate.id === selection.runner_id));
  const models = $derived(taskRunModelOptions(runner, allowDefaults));
  const selectedModel = $derived(models.find((option) => option.id === selection.model));
  const efforts = $derived(
    allowDefaults && selectedModel?.reasoning_efforts.length
      ? [null, ...selectedModel.reasoning_efforts]
      : selectedModel?.reasoning_efforts ?? [],
  );
  const modelSummary = $derived(
    [
      selectedModel?.label ?? selection.model ?? 'No model',
      selection.reasoning_effort ? effortLabel(selection.reasoning_effort) : '',
    ].filter(Boolean).join(' · '),
  );
  const visibleModels = $derived.by(() => {
    const term = query.trim().toLowerCase();
    return models.filter(
      (option) => option.label.toLowerCase().includes(term) || option.id?.toLowerCase().includes(term),
    );
  });

  $effect(() => {
    void query;
    activeIndex = 0;
  });

  function agentLabel(agent: string): string {
    return desktopAgentDefinition(agent).label;
  }

  function effortLabel(effort: string | null): string {
    return effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : 'Default';
  }

  function handleOpenChange(nextOpen: boolean): void {
    open = nextOpen;
    if (open) {
      activeIndex = 0;
      void onOpen?.();
    } else {
      query = '';
    }
  }

  function chooseAgent(candidate: TaskRunnerView): void {
    if (candidate.id === selection.runner_id) return;
    onSelect(taskModelSelection(candidate.id, taskRunModelOptions(candidate, allowDefaults)[0], null, allowDefaults));
    query = '';
    activeIndex = 0;
    void tick().then(() => searchInput?.focus());
  }

  async function chooseModel(option: (typeof models)[number]): Promise<void> {
    onSelect(taskModelSelection(selection.runner_id, option, selection.reasoning_effort, allowDefaults));
    query = '';
    await tick();
    revealOption(Math.max(0, visibleModels.findIndex((model) => model.id === option.id)));
  }

  function revealOption(index: number): void {
    activeIndex = index;
    modelOptions?.querySelector(`[data-model-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function chooseReasoningEffort(reasoningEffort: string | null): void {
    onSelect({ ...selection, reasoning_effort: reasoningEffort });
    handleOpenChange(false);
  }

  function onSearchKeydown(event: KeyboardEvent): void {
    const count = visibleModels.length;
    if (event.isComposing || count === 0) return;
    switch (event.key) {
      case 'Home':
        event.preventDefault();
        revealOption(0);
        break;
      case 'End':
        event.preventDefault();
        revealOption(count - 1);
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        revealOption((activeIndex + direction + count) % count);
        break;
      }
      case 'Enter': {
        event.preventDefault();
        const option = visibleModels[activeIndex];
        if (option) void chooseModel(option);
        break;
      }
    }
  }
</script>

{#if runner}
  <Popover.Root {open} onOpenChange={handleOpenChange}>
    <Popover.Trigger>
      {#snippet child({ props })}
        <button
          {...props}
          type="button"
          aria-label="Agent and model"
          title={`${agentLabel(runner.agent)} · ${modelSummary} · ${runner.online ? 'Online' : 'Offline'}`}
          {disabled}
          class="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md px-2.5 text-label font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-foreground/5"
        >
          <AgentIcon agent={runner.agent} class="size-3.5 shrink-0" />
          <span class="min-w-0 truncate">
            {agentLabel(runner.agent)}<span class="text-muted-foreground"> · {modelSummary}</span>
          </span>
          <ChevronDown
            class="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 {open ? 'rotate-180' : ''}"
            aria-hidden="true"
          />
        </button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content
      align="end"
      side="top"
      sideOffset={6}
      collisionPadding={12}
      onOpenAutoFocus={(event) => {
        if (!searchInput) return;
        event.preventDefault();
        searchInput.focus();
      }}
      class="z-(--z-popover) h-[min(20rem,var(--bits-popover-content-available-height))] w-[min(30rem,calc(100vw-1.5rem))] gap-0 overflow-hidden rounded-2xl p-0"
    >
      <div class="flex h-full min-w-0 flex-row">
        <div
          class="flex w-10 shrink-0 flex-col items-center gap-1 overflow-y-auto p-1.5"
          role="group"
          aria-label="Agent"
        >
          {#each runners as candidate (candidate.id)}
            <button
              type="button"
              aria-label={agentLabel(candidate.agent)}
              aria-pressed={candidate.id === selection.runner_id}
              title={`${agentLabel(candidate.agent)} · ${candidate.online ? 'Online' : 'Offline'}`}
              class="inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors {candidate.id ===
              selection.runner_id
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}"
              onclick={() => chooseAgent(candidate)}
            >
              <AgentIcon agent={candidate.agent} class="size-4 shrink-0" />
            </button>
          {/each}
        </div>
        <div class="flex min-w-0 flex-1 flex-col">
          {#if models.length > 0}
            <div class="m-1.5 flex shrink-0 items-center gap-2 rounded-lg bg-muted/50 px-2.5">
              <Search class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Input
                bind:ref={searchInput}
                bind:value={query}
                role="combobox"
                aria-label="Search models"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls={optionsId}
                aria-activedescendant={visibleModels[activeIndex] ? `${optionsId}-${activeIndex}` : undefined}
                placeholder="Search models…"
                class="h-8 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-label shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0"
                onkeydown={onSearchKeydown}
              />
            </div>
            <div
              bind:this={modelOptions}
              id={optionsId}
              role="listbox"
              aria-label="Models"
              class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-1.5"
            >
              {#each visibleModels as option, index (option.id)}
                <button
                  id={`${optionsId}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={selection.model === option.id}
                  data-model-index={index}
                  tabindex="-1"
                  title={option.label}
                  class="flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-label font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none {activeIndex === index ? 'bg-muted' : ''}"
                  onpointerenter={() => (activeIndex = index)}
                  onmousedown={(event) => event.preventDefault()}
                  onclick={() => void chooseModel(option)}
                >
                  <span class="min-w-0 flex-1 truncate">{option.label}</span>
                  {#if selection.model === option.id}
                    <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                  {/if}
                </button>
              {:else}
                <p class="m-0 px-2.5 py-3 text-label text-muted-foreground">No matches</p>
              {/each}
            </div>
          {:else}
            <p class="m-0 px-2.5 py-3 text-label text-muted-foreground">No models available</p>
          {/if}
        </div>
        {#if efforts.length > 0}
          <aside
            class="flex w-36 shrink-0 flex-col bg-muted/20 p-2 sm:w-48 sm:p-3"
            aria-label={`Reasoning for ${selectedModel?.label}`}
          >
            <div class="flex items-center justify-between gap-2 text-caption text-muted-foreground">
              <span>Reasoning</span>
              <span class="min-w-0 truncate font-medium text-foreground" title={selectedModel?.label}>
                {selectedModel?.label}
              </span>
            </div>
            <div class="mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto" role="group" aria-label="Reasoning effort">
              {#each efforts as effort (effort)}
                <button
                  type="button"
                  aria-pressed={selection.reasoning_effort === effort}
                  class="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-label font-medium transition-colors {selection.reasoning_effort ===
                  effort
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'}"
                  onclick={() => chooseReasoningEffort(effort)}
                >
                  <span class="flex-1">{effortLabel(effort)}</span>
                  {#if selection.reasoning_effort === effort}
                    <Check class="size-3.5 shrink-0" aria-hidden="true" />
                  {/if}
                </button>
              {/each}
            </div>
          </aside>
        {/if}
      </div>
    </Popover.Content>
  </Popover.Root>
{/if}
