<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { goto, invalidate } from '$app/navigation';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Folder from '@lucide/svelte/icons/folder';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import ImagePlus from '@lucide/svelte/icons/image-plus';
  import Monitor from '@lucide/svelte/icons/monitor';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import {
    primaryTaskSourceFolder,
    taskSourceFolderLabel,
    type TaskRunnerView,
    type AgentTaskView,
    type AgentTaskContextRef,
    type TaskSourceFolders,
  } from '@provon/tasks/tasks';
  import { createAgentTask, listTaskRunners, updateTaskSourceFolders } from '$lib/api/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import { getDesktopHost } from '$lib/desktop-host';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import AgentIcon from './AgentIcon.svelte';
  import TaskComposerImages from './TaskComposerImages.svelte';
  import TaskSourceFoldersForm from './TaskSourceFoldersForm.svelte';
  import {
    TASK_IMAGE_ACCEPT,
    TASK_IMAGE_MAX_COUNT,
    TASK_IMAGE_MAX_MB,
    createTaskComposerImages,
  } from './task-composer-images.svelte';

  let {
    projectId,
    projectName,
    projectSlug,
    sourceFolderBindings = [],
    canConfigureSourceFolders = false,
    onSourceFoldersSaved,
    runners = [],
    onCreated,
    initialContextRefs = [],
  }: {
    projectId: string;
    projectName: string;
    projectSlug: string;
    sourceFolderBindings?: TaskSourceFolders[];
    canConfigureSourceFolders?: boolean;
    onSourceFoldersSaved?: () => void | Promise<void>;
    runners?: TaskRunnerView[];
    onCreated?: (task: AgentTaskView) => void;
    initialContextRefs?: AgentTaskContextRef[];
  } = $props();

  const desktopHost = getDesktopHost();
  const canStartRunnerLocally = typeof desktopHost?.taskRunner?.start === 'function';
  const stripTriggerClass =
    'inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 text-label font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/5';
  const folderTriggerClass =
    'inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 text-label text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/5 data-[state=open]:text-foreground';
  const menuContentClass = 'z-(--z-popover) w-80';
  const menuItemClass = 'cursor-pointer rounded-md text-label';

  let availableRunners = $state<TaskRunnerView[]>(untrack(() => runners));
  let selectedRunnerId = $state<string>(
    untrack(
      () => runners.find((runner) => runner.online)?.id ?? runners[0]?.id ?? '',
    ),
  );
  let foldersDialogOpen = $state(false);
  let foldersPopoverOpen = $state(false);
  let folderQuery = $state('');
  let updatingPrimary = $state<string | null>(null);
  let model = $state('');
  let reasoningEffort = $state('');
  let prompt = $state('');
  let contextRefs = $state<AgentTaskContextRef[]>(untrack(() => initialContextRefs));
  let lastInitialContextRefs: AgentTaskContextRef[] | null = null;
  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  const images = createTaskComposerImages();
  let submitting = $state(false);
  let startingRunner = $state(false);
  let refreshing = $state(false);
  let error = $state<string | null>(null);
  let lastRunnerId = '';

  const selectedRunner = $derived(
    availableRunners.find((runner) => runner.id === selectedRunnerId) ?? null,
  );
  const selectedBinding = $derived(
    sourceFolderBindings.find(
      (binding) => binding.device_id === selectedRunner?.device_id,
    ) ?? null,
  );
  const folders = $derived(selectedBinding?.folders ?? []);
  const primaryFolder = $derived(primaryTaskSourceFolder(folders));
  const folderSummary = $derived(
    primaryFolder ? taskSourceFolderLabel(primaryFolder.path) : '',
  );
  const folderTitle = $derived(folders.map((folder) => folder.path).join('\n'));
  const visibleFolders = $derived.by(() => {
    const query = folderQuery.trim().toLowerCase();
    if (!query) return folders;
    return folders.filter(
      (folder) =>
        taskSourceFolderLabel(folder.path).toLowerCase().includes(query) ||
        folder.path.toLowerCase().includes(query),
    );
  });
  const models = $derived(selectedRunner?.capabilities.models ?? []);
  const selectedModel = $derived(models.find((option) => option.id === model) ?? null);
  const efforts = $derived(selectedModel?.reasoning_efforts ?? []);
  const modelSummary = $derived(
    [
      selectedModel?.label ?? (model || 'Agent default'),
      reasoningEffort ? effortLabel(reasoningEffort) : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
  const placeholder = $derived(
    folderSummary
      ? `Describe the task for the agent to run in ${folderSummary}`
      : `Describe the task for the agent to run in ${projectName}`,
  );

  $effect(() => {
    const el = textareaEl;
    // Read the draft so the height follows programmatic clears and restored text.
    void prompt;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  });

  onDestroy(() => {
    images.dispose();
  });

  $effect(() => {
    if (initialContextRefs === lastInitialContextRefs) return;
    lastInitialContextRefs = initialContextRefs;
    contextRefs = initialContextRefs;
  });

  function removeContextRef(ref: AgentTaskContextRef): void {
    contextRefs = contextRefs.filter(
      (candidate) => !(candidate.kind === ref.kind && candidate.id === ref.id),
    );
  }

  $effect(() => {
    if (selectedRunnerId === lastRunnerId) return;
    lastRunnerId = selectedRunnerId;
    // Leave the model unset so the agent CLI keeps its own configured default.
    model = '';
    reasoningEffort = '';
    foldersPopoverOpen = false;
    folderQuery = '';
  });

  function agentLabel(agent: string): string {
    return desktopAgentDefinition(agent).label;
  }

  function effortLabel(effort: string): string {
    return effort.charAt(0).toUpperCase() + effort.slice(1);
  }

  function chooseModel(option: (typeof models)[number]): void {
    model = option.id;
    if (!option.reasoning_efforts.includes(reasoningEffort)) reasoningEffort = '';
  }

  function chooseDefaultModel(): void {
    model = '';
    reasoningEffort = '';
  }

  async function refreshRunners(): Promise<void> {
    refreshing = true;
    try {
      const result = await listTaskRunners(apiClient.withProject(projectId));
      availableRunners = result.runners;
      if (!availableRunners.some((runner) => runner.id === selectedRunnerId)) {
        selectedRunnerId =
          availableRunners.find((runner) => runner.online)?.id ??
          availableRunners[0]?.id ??
          '';
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Failed to load task runners.';
    } finally {
      refreshing = false;
    }
  }

  async function startRunnerOnThisComputer(): Promise<void> {
    if (!desktopHost?.taskRunner?.start) return;
    startingRunner = true;
    error = null;
    try {
      await desktopHost.taskRunner.start();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await refreshRunners();
        if (availableRunners.some((runner) => runner.online)) break;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not start the local runner.';
    } finally {
      startingRunner = false;
    }
  }

  async function handleSourceFoldersSaved(): Promise<void> {
    await onSourceFoldersSaved?.();
    foldersDialogOpen = false;
  }

  async function selectPrimaryFolder(path: string): Promise<void> {
    if (!selectedRunner || updatingPrimary) return;
    foldersPopoverOpen = false;
    if (primaryFolder?.path === path) return;
    updatingPrimary = path;
    error = null;
    try {
      await updateTaskSourceFolders(
        apiClient.withProject(projectId),
        selectedRunner.device_id,
        folders.map((folder) => ({ ...folder, primary: folder.path === path })),
      );
      await onSourceFoldersSaved?.();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not select this folder.';
    } finally {
      updatingPrimary = null;
    }
  }

  function onPromptKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    if (event.altKey || (event.ctrlKey && event.metaKey) || (event.shiftKey && (event.ctrlKey || event.metaKey))) {
      return;
    }
    // Shift+Enter keeps its native line break.
    if (event.shiftKey) return;
    const legacyKeyCode = (event as KeyboardEvent & { keyCode?: number }).keyCode;
    if (event.isComposing || legacyKeyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    void submit();
  }

  function handleFileInput(event: Event): void {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const input = event.currentTarget;
    const files = input.files ? [...input.files] : [];
    input.value = '';
    images.append(files);
  }

  function handlePaste(event: ClipboardEvent): void {
    if (submitting) return;
    images.handlePaste(event);
  }

  function openImagePicker(): void {
    if (submitting) return;
    fileInputEl?.click();
  }

  async function submit(): Promise<void> {
    const trimmed = prompt.trim();
    const files = images.images.map((image) => image.file);
    if (
      !selectedRunnerId ||
      (!trimmed && files.length === 0) ||
      submitting ||
      folders.length === 0
    ) {
      return;
    }
    submitting = true;
    error = null;
    images.error = null;
    try {
      const effectiveEffort = efforts.includes(reasoningEffort) ? reasoningEffort : null;
      const result = await createAgentTask(
        apiClient.withProject(projectId),
        {
          runner_id: selectedRunnerId,
          prompt: trimmed,
          model: model || null,
          reasoning_effort: effectiveEffort,
          context_refs: contextRefs,
        },
        files,
      );
      prompt = '';
      images.clear();
      onCreated?.(result.task);
      void invalidate('provon:tasks');
      await goto(workspaceProjectRoutes.task(projectSlug, result.task.id));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not dispatch the task.';
    } finally {
      submitting = false;
    }
  }
</script>

<div class="flex w-full flex-col gap-3">
  {#if selectedRunner && folders.length === 0}
    <div
      class="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-muted px-3 py-2 text-label text-warning-muted-foreground"
      role="status"
    >
      <FolderPlus class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1">
        {canConfigureSourceFolders
          ? `Add source folders on ${selectedRunner.device_name} before running tasks.`
          : `Ask a project admin to add source folders on ${selectedRunner.device_name} before running tasks.`}
      </span>
    </div>
  {/if}
  <div class="flex flex-col">
    <div class="flex flex-wrap items-center gap-1 rounded-t-2xl bg-muted px-2 pb-4 pt-1.5">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <button {...props} type="button" aria-label="Task runner" class={stripTriggerClass}>
              {#if selectedRunner}
                <AgentIcon agent={selectedRunner.agent} class="size-3.5 shrink-0" />
                <span class="min-w-0 truncate" title={selectedRunner.device_name}>
                  <span class="sr-only">{agentLabel(selectedRunner.agent)} · </span>{selectedRunner.device_name}
                </span>
                <span class="flex shrink-0 items-center gap-1 text-caption font-normal text-muted-foreground">
                  <span
                    class="size-1.5 shrink-0 rounded-full {selectedRunner.online
                      ? 'bg-success'
                      : 'bg-muted-foreground'}"
                    aria-hidden="true"
                  ></span>
                  {selectedRunner.online ? 'Online' : 'Offline'}
                </span>
              {:else}
                <span class="text-muted-foreground">Select an agent</span>
              {/if}
            </button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start" side="top" sideOffset={6} class={menuContentClass}>
          {#if availableRunners.length === 0}
            <div class="px-0.5 pb-2">
              <p class="m-0 text-label font-medium text-foreground">Connect an agent</p>
              <p class="m-0 mt-1 text-caption leading-relaxed text-muted-foreground">
                Connect an agent to this project, then on the computer that should execute tasks sign in with the Provon CLI and start the runner.
              </p>
              <pre class="m-0 mt-2 w-full overflow-x-auto rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-left font-mono text-caption leading-relaxed text-foreground">provon auth login
provon runner start</pre>
            </div>
            <DropdownMenu.Separator />
          {:else}
            {#each availableRunners as runner (runner.id)}
              <DropdownMenu.Item class={menuItemClass} onclick={() => (selectedRunnerId = runner.id)}>
                <span class="flex w-full min-w-0 items-center gap-2">
                  <AgentIcon agent={runner.agent} class="size-3.5 shrink-0" />
                  <span class="min-w-0 flex-1 truncate" title={runner.device_name}>
                    <span class="sr-only">{agentLabel(runner.agent)} · </span>{runner.device_name}
                  </span>
                  <span class="flex w-14 shrink-0 items-center gap-1 text-caption text-muted-foreground">
                    <span
                      class="size-1.5 shrink-0 rounded-full {runner.online
                        ? 'bg-success'
                        : 'bg-muted-foreground'}"
                      aria-hidden="true"
                    ></span>
                    {runner.online ? 'Online' : 'Offline'}
                  </span>
                  <span class="flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
                    {#if runner.id === selectedRunnerId}
                      <Check class="size-3.5 shrink-0 text-foreground" />
                    {/if}
                  </span>
                </span>
              </DropdownMenu.Item>
            {/each}
            <DropdownMenu.Separator />
          {/if}
          <DropdownMenu.Item class={menuItemClass} onclick={() => void refreshRunners()}>
            <RefreshCw class="size-3.5 {refreshing ? 'animate-spin' : ''}" aria-hidden="true" />
            <span>{refreshing ? 'Refreshing runners…' : 'Refresh runners'}</span>
          </DropdownMenu.Item>
          {#if canStartRunnerLocally}
            <DropdownMenu.Item
              class={menuItemClass}
              disabled={startingRunner}
              onclick={() => void startRunnerOnThisComputer()}
            >
              <Monitor class="size-3.5" aria-hidden="true" />
              <span>{startingRunner ? 'Starting runner…' : 'Start runner on this computer'}</span>
            </DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      {#if folders.length > 0 && canConfigureSourceFolders}
        <Popover.Root bind:open={foldersPopoverOpen}>
          <Popover.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                aria-label="Project folders"
                class={folderTriggerClass}
                title={folderTitle}
                disabled={updatingPrimary !== null}
              >
                <Folder class="size-3.5 shrink-0" aria-hidden="true" />
                <span class="min-w-0 truncate">{folderSummary}</span>
                {#if folders.length > 1}
                  <span class="shrink-0">+{folders.length - 1}</span>
                {/if}
              </button>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content
            align="start"
            side="bottom"
            sideOffset={6}
            class="w-72 gap-0 overflow-hidden rounded-2xl p-0"
          >
            <div class="flex items-center gap-2 px-3 py-2">
              <Search class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Input
                bind:value={folderQuery}
                aria-label="Search folders"
                placeholder="Search folders"
                class="h-7 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-body shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0"
              />
            </div>
            <div class="h-px bg-border-subtle"></div>
            <div class="max-h-60 overflow-y-auto p-1.5">
              {#each visibleFolders as folder (folder.path)}
                <button
                  type="button"
                  aria-pressed={folder.primary}
                  title={folder.path}
                  class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-body text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                  onclick={() => void selectPrimaryFolder(folder.path)}
                >
                  <Folder class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span class="min-w-0 flex-1 truncate">
                    {taskSourceFolderLabel(folder.path)}
                  </span>
                  {#if folder.primary}
                    <Check class="size-4 shrink-0 text-foreground" aria-hidden="true" />
                  {/if}
                </button>
              {:else}
                <p class="m-0 px-2.5 py-2 text-caption text-muted-foreground">No folders found</p>
              {/each}
            </div>
            <div class="h-px bg-border-subtle"></div>
            <div class="p-1.5">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-body text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                onclick={() => {
                  foldersPopoverOpen = false;
                  foldersDialogOpen = true;
                }}
              >
                <FolderPlus class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Add folder</span>
              </button>
            </div>
          </Popover.Content>
        </Popover.Root>
      {:else if folders.length > 0}
        <span
          class="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 px-2.5 text-label text-muted-foreground"
          title={folderTitle}
        >
          <Folder class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 truncate">{folderSummary}</span>
          {#if folders.length > 1}
            <span class="shrink-0">+{folders.length - 1}</span>
          {/if}
        </span>
      {:else if selectedRunner && canConfigureSourceFolders}
        <button
          type="button"
          aria-label="Add source folders"
          class={folderTriggerClass}
          onclick={() => (foldersDialogOpen = true)}
        >
          <FolderPlus class="size-3.5 shrink-0" aria-hidden="true" />
          <span>Add source folders</span>
        </button>
      {:else if selectedRunner}
        <span class="inline-flex h-7 items-center gap-1.5 px-2.5 text-label text-muted-foreground">
          <FolderPlus class="size-3.5 shrink-0" aria-hidden="true" />
          No source folders
        </span>
      {/if}
    </div>

    <div
      class="relative -mt-2.5 flex flex-col rounded-2xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/35"
      onpaste={handlePaste}
    >
      {#if contextRefs.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 px-3 pt-2.5">
          {#each contextRefs as ref (`${ref.kind}:${ref.id}`)}
            <span class="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-caption text-foreground">
              <span class="truncate">Context: {ref.kind} · {ref.label || ref.id}</span>
              <button
                type="button"
                class="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                aria-label={`Remove ${ref.kind} context`}
                onclick={() => removeContextRef(ref)}
              >
                <X class="size-3" />
              </button>
            </span>
          {/each}
        </div>
      {/if}
      <TaskComposerImages
        images={images.images}
        disabled={submitting}
        onRemove={images.remove}
        class="px-3 pt-2.5"
      />
      <Textarea
        bind:ref={textareaEl}
        bind:value={prompt}
        rows={1}
        {placeholder}
        aria-label="Task prompt"
        class="max-h-72 min-h-20 resize-none overflow-y-auto border-0 bg-transparent px-4 pb-1 pt-3.5 text-body leading-5 shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
        oninput={() => {
          images.error = null;
        }}
        onkeydown={onPromptKeydown}
      />
      {#if images.error}
        <p
          class="m-0 flex items-start gap-1.5 px-4 pb-1 text-caption text-destructive-muted-foreground"
          role="alert"
        >
          <CircleAlert class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words [overflow-wrap:anywhere]">{images.error}</span>
        </p>
      {/if}

      <div class="flex items-center justify-between gap-1.5 px-3 pb-2.5 pt-1">
        <button
          type="button"
          class="-ml-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          aria-label="Attach images"
          title={`Attach images (up to ${TASK_IMAGE_MAX_COUNT}, ${TASK_IMAGE_MAX_MB} MB each)`}
          disabled={submitting || images.images.length >= TASK_IMAGE_MAX_COUNT}
          onclick={openImagePicker}
        >
          <ImagePlus class="size-4" aria-hidden="true" />
        </button>
        <div class="flex items-center gap-1.5">
        {#if models.length > 0}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    aria-label="Model and reasoning effort"
                    class="inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full px-2.5 text-label font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/5"
                  >
                    <span class="truncate">{modelSummary}</span>
                    <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" side="top" sideOffset={6} class="z-(--z-popover) w-60">
                <DropdownMenu.Label class="text-caption text-muted-foreground">Model</DropdownMenu.Label>
                <DropdownMenu.Item class={menuItemClass} onclick={chooseDefaultModel}>
                  <span class="flex w-full min-w-0 items-center justify-between gap-2">
                    <span class="truncate">Agent default</span>
                    {#if model === ''}
                      <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                    {/if}
                  </span>
                </DropdownMenu.Item>
                {#each models as option (option.id)}
                  <DropdownMenu.Item class={menuItemClass} onclick={() => chooseModel(option)}>
                    <span class="flex w-full min-w-0 items-center justify-between gap-2">
                      <span class="truncate">{option.label}</span>
                      {#if model === option.id}
                        <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                      {/if}
                    </span>
                  </DropdownMenu.Item>
                {/each}
                {#if efforts.length > 0}
                  <DropdownMenu.Separator />
                  <DropdownMenu.Label class="text-caption text-muted-foreground">
                    Reasoning effort
                  </DropdownMenu.Label>
                  <DropdownMenu.Item class={menuItemClass} onclick={() => (reasoningEffort = '')}>
                    <span class="flex w-full min-w-0 items-center justify-between gap-2">
                      <span class="truncate">Default</span>
                      {#if reasoningEffort === ''}
                        <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                      {/if}
                    </span>
                  </DropdownMenu.Item>
                  {#each efforts as effort (effort)}
                    <DropdownMenu.Item class={menuItemClass} onclick={() => (reasoningEffort = effort)}>
                      <span class="flex w-full min-w-0 items-center justify-between gap-2">
                        <span class="truncate">{effortLabel(effort)}</span>
                        {#if reasoningEffort === effort}
                          <Check class="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                        {/if}
                      </span>
                    </DropdownMenu.Item>
                  {/each}
                {/if}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}

          <Tooltip.Provider delayDuration={300}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    size="icon-lg"
                    class="shrink-0"
                    aria-label="Dispatch task"
                    disabled={(!prompt.trim() && images.images.length === 0) || !selectedRunnerId || submitting || folders.length === 0}
                    onclick={() => void submit()}
                  >
                    {#if submitting}
                      <Spinner class="size-4" />
                    {:else}
                      <ArrowUp class="size-4" />
                    {/if}
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="top" sideOffset={6} class="text-caption">
                Send task · Enter
              </Tooltip.Content>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      </div>
      <input
        bind:this={fileInputEl}
        type="file"
        accept={TASK_IMAGE_ACCEPT}
        multiple
        class="hidden"
        aria-hidden="true"
        tabindex="-1"
        disabled={submitting}
        onchange={handleFileInput}
      />
    </div>
  </div>

  {#if error}
    <div
      class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
      role="alert"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1">{error}</span>
    </div>
  {/if}
</div>

{#if canConfigureSourceFolders && selectedRunner}
  <Dialog.Root bind:open={foldersDialogOpen}>
    <Dialog.Content class="sm:max-w-lg">
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium tracking-tight-title">Project folders</Dialog.Title>
      </Dialog.Header>
      {#key selectedRunner.device_id}
        <TaskSourceFoldersForm
          {projectId}
          deviceId={selectedRunner.device_id}
          {folders}
          onSaved={handleSourceFoldersSaved}
        />
      {/key}
    </Dialog.Content>
  </Dialog.Root>
{/if}

