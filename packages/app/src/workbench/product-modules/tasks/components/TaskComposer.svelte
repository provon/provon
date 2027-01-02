<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto, invalidate } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Folder from '@lucide/svelte/icons/folder';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import Monitor from '@lucide/svelte/icons/monitor';
  import Plus from '@lucide/svelte/icons/plus';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import {
    primaryTaskSourceFolder,
    taskSourceFolderLabel,
    type TaskRunnerView,
    type TaskRunSelection,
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
  import { page } from '$app/state';
  import { getDesktopHost } from '$lib/desktop-host';
  import {
    organizationSlugForProject,
    workspaceOrganizationRoutes,
  } from '$lib/workspace/organization-routes';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { WorkspaceSummary } from '@provon/api/workbench/api-types';
  import TaskPromptComposer from './TaskPromptComposer.svelte';
  import TaskRunPicker from './TaskRunPicker.svelte';
  import TaskSourceFoldersForm from './TaskSourceFoldersForm.svelte';
  import {
    defaultTaskAgent,
    defaultTaskDeviceKey,
    defaultTaskModel,
    taskDeviceOptions,
    taskModelSelection,
  } from './task-composer-selection';

  let {
    projectId,
    projectSlug,
    sourceFolderBindings = [],
    canConfigureSourceFolders = false,
    onSourceFoldersSaved,
    runners = [],
    onCreated,
    initialContextRefs = [],
  }: {
    projectId: string;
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
  const organizationSlug = $derived(
    organizationSlugForProject(
      (page.data as { workspace?: WorkspaceSummary | null }).workspace,
      projectId,
    ),
  );
  const stripTriggerClass =
    'inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md px-2.5 text-label font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-foreground/5';
   const menuItemClass = 'cursor-pointer rounded-md text-label';

  interface ComposerPreferences {
    deviceKey: string;
    agent: string;
    model: string;
    reasoningEffort: string;
  }

  function draftKey(projectId: string): string {
    return `provon:task-composer:draft:${projectId}`;
  }

  function preferencesKey(projectId: string): string {
    return `provon:task-composer:preferences:${projectId}`;
  }

  function readComposerDraft(projectId: string): string {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem(draftKey(projectId)) ?? '';
    } catch {
      return '';
    }
  }

  function writeComposerDraft(projectId: string, prompt: string): void {
    if (typeof window === 'undefined') return;
    try {
      if (prompt) window.localStorage.setItem(draftKey(projectId), prompt);
      else window.localStorage.removeItem(draftKey(projectId));
    } catch {
      // Storage can be unavailable or full; the composer still works without persistence.
    }
  }

  function readComposerPreferences(projectId: string): Partial<ComposerPreferences> {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(preferencesKey(projectId));
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Partial<ComposerPreferences>;
      return {
        ...(typeof parsed.deviceKey === 'string' ? { deviceKey: parsed.deviceKey } : {}),
        ...(typeof parsed.agent === 'string' ? { agent: parsed.agent } : {}),
        ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
        ...(typeof parsed.reasoningEffort === 'string'
          ? { reasoningEffort: parsed.reasoningEffort }
          : {}),
      };
    } catch {
      return {};
    }
  }

  function writeComposerPreferences(projectId: string, preferences: ComposerPreferences): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(preferencesKey(projectId), JSON.stringify(preferences));
    } catch {
      // Persistence is a convenience; ignore unavailable storage.
    }
  }

  const initialPreferences = untrack(() => readComposerPreferences(projectId));
  const initialDevices = untrack(() => taskDeviceOptions(runners, null));
  const initialDeviceKey = untrack(() =>
    defaultTaskDeviceKey(initialDevices, initialPreferences.deviceKey ?? ''),
  );
  const initialAgent = untrack(() =>
    defaultTaskAgent(
      initialDevices.find((device) => device.key === initialDeviceKey)?.runners ?? [],
      initialPreferences.agent ?? '',
    ),
  );
  let availableRunners = $state<TaskRunnerView[]>(untrack(() => runners));
  let localDevice = $state<{ deviceId: string | null; deviceName: string | null } | null>(null);
  let userSelectedDevice = false;
  let selectedDeviceKey = $state(untrack(() => initialDeviceKey));
  let selectedAgent = $state(untrack(() => initialAgent));
  let foldersDialogOpen = $state(false);
  let foldersPopoverOpen = $state(false);
  let folderQuery = $state('');
  let updatingPrimary = $state<string | null>(null);
  let model = $state(untrack(() => initialPreferences.model ?? ''));
  let reasoningEffort = $state(untrack(() => initialPreferences.reasoningEffort ?? ''));
  let prompt = $state(untrack(() => readComposerDraft(projectId)));
  let contextRefs = $state<AgentTaskContextRef[]>(untrack(() => initialContextRefs));
  let lastInitialContextRefs: AgentTaskContextRef[] | null = null;
  let submitting = $state(false);
  let startingRunner = $state(false);
  let refreshing = false;
  let error = $state<string | null>(null);
  let lastRunnerScope = untrack(() => `${initialDeviceKey}:${initialAgent}`);

  const devices = $derived(taskDeviceOptions(availableRunners, localDevice));
  const selectedDevice = $derived(
    devices.find((device) => device.key === selectedDeviceKey) ?? null,
  );
  const selectedRunner = $derived(
    selectedDevice?.runners.find((runner) => runner.agent === selectedAgent) ?? null,
  );

  $effect(() => {
    const deviceKey = defaultTaskDeviceKey(devices, selectedDeviceKey);
    if (deviceKey !== selectedDeviceKey) selectedDeviceKey = deviceKey;
    const agent = defaultTaskAgent(
      devices.find((device) => device.key === deviceKey)?.runners ?? [],
      selectedAgent,
    );
    if (agent !== selectedAgent) selectedAgent = agent;
  });

  const selectedBinding = $derived(
    sourceFolderBindings.find((binding) => binding.device_id === selectedDevice?.deviceId) ?? null,
  );
  const folders = $derived(selectedBinding?.folders ?? []);
  const primaryFolder = $derived(primaryTaskSourceFolder(folders));
  const folderSummary = $derived(
    primaryFolder ? taskSourceFolderLabel(primaryFolder.path) : '',
  );
  const folderTitle = $derived(folders.map((folder) => folder.path).join('\n'));
  const workspaceListHeight = $derived(`${Math.min(192, folders.length * 36 + 16)}px`);
  const visibleFolders = $derived.by(() => {
    const query = folderQuery.trim().toLowerCase();
    if (!query) return folders;
    return folders.filter(
      (folder) =>
        taskSourceFolderLabel(folder.path).toLowerCase().includes(query) ||
        folder.path.toLowerCase().includes(query),
    );
  });
  const runSelection = $derived(
    selectedRunner
      ? taskModelSelection(
          selectedRunner.id,
          defaultTaskModel(selectedRunner.capabilities.models, model),
          reasoningEffort,
        )
      : null,
  );
  const placeholder = 'Describe the task…';


  onMount(() => {
    void loadLocalDevice();
    void refreshRunners();
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshRunners();
    };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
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
    const runnerScope = `${selectedDeviceKey}:${selectedRunner?.agent ?? ''}`;
    if (runnerScope !== lastRunnerScope) {
      lastRunnerScope = runnerScope;
      model = '';
      reasoningEffort = '';
      foldersPopoverOpen = false;
      folderQuery = '';
    }
    const selectedModelId = runSelection?.model ?? '';
    if (model !== selectedModelId) model = selectedModelId;
    const nextReasoningEffort = runSelection?.reasoning_effort ?? '';
    if (reasoningEffort !== nextReasoningEffort) reasoningEffort = nextReasoningEffort;
    writeComposerPreferences(projectId, {
      deviceKey: selectedDeviceKey,
      agent: selectedRunner?.agent ?? '',
      model,
      reasoningEffort,
    });
  });

  $effect(() => {
    writeComposerDraft(projectId, prompt);
  });

  const offlineSelected = $derived(selectedRunner !== null && !selectedRunner.online);

  function chooseDevice(deviceKey: string): void {
    userSelectedDevice = true;
    selectedDeviceKey = deviceKey;
    selectedAgent = defaultTaskAgent(
      devices.find((device) => device.key === deviceKey)?.runners ?? [],
      selectedAgent,
    );
    foldersPopoverOpen = false;
    folderQuery = '';
  }

  function chooseRunSelection(selection: TaskRunSelection): void {
    const runner = selectedDevice?.runners.find((candidate) => candidate.id === selection.runner_id);
    if (!runner) return;
    lastRunnerScope = `${selectedDeviceKey}:${runner.agent}`;
    selectedAgent = runner.agent;
    model = selection.model ?? '';
    reasoningEffort = selection.reasoning_effort ?? '';
  }

  async function loadLocalDevice(): Promise<void> {
    if (!desktopHost?.taskRunner?.device) return;
    try {
      localDevice = await desktopHost.taskRunner.device();
      if (!userSelectedDevice && !initialPreferences.deviceKey && localDevice.deviceId) {
        selectedDeviceKey = 'local';
        selectedAgent = defaultTaskAgent(
          availableRunners.filter((runner) => runner.device_id === localDevice?.deviceId),
          '',
        );
      }
    } catch {
      // Device identity is optional metadata; runner status polling remains available.
    }
  }

  async function refreshRunners(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      const result = await listTaskRunners(apiClient.withProject(projectId));
      availableRunners = result.runners;
    } catch {
      // Keep the last known state and retry on the next automatic refresh.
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
      await loadLocalDevice();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await refreshRunners();
        if (
          localDevice?.deviceId
            ? devices.some((device) => device.local && device.online)
            : availableRunners.some((runner) => runner.online)
        ) {
          break;
        }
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
    const deviceId = selectedDevice?.deviceId;
    if (!deviceId || updatingPrimary) return;
    foldersPopoverOpen = false;
    if (primaryFolder?.path === path) return;
    updatingPrimary = path;
    error = null;
    try {
      await updateTaskSourceFolders(
        apiClient.withProject(projectId),
        deviceId,
        folders.map((folder) => ({ ...folder, primary: folder.path === path })),
      );
      await onSourceFoldersSaved?.();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not select this folder.';
    } finally {
      updatingPrimary = null;
    }
  }

  async function submitTask(
    text: string,
    files: readonly File[],
    options: { stay: boolean },
  ): Promise<void> {
    if (!runSelection?.model) return;
    error = null;
    const result = await createAgentTask(
      apiClient.withProject(projectId),
      {
        ...runSelection,
        prompt: text,
        context_refs: contextRefs,
      },
      files,
    );
    onCreated?.(result.task);
    if (options.stay) {
      toast.success('Task sent');
      void invalidate('provon:tasks');
      return;
    }
    // Refresh the sidebar task list as part of the navigation; starting a
    // separate invalidate() navigation here aborts this goto.
    await goto(workspaceProjectRoutes.task(projectSlug, result.task.id), {
      invalidate: ['provon:tasks'],
    });
  }
</script>

<div class="flex w-full flex-col gap-3">
  {#if !selectedRunner}
    <div class="flex flex-col gap-2 rounded-xl border border-border bg-card px-3.5 py-3" role="status">
      <div class="min-w-0">
        <p class="m-0 text-label font-medium text-foreground">Connect an agent to start</p>
        <p class="m-0 mt-1 text-caption leading-relaxed text-muted-foreground">
          Connect an agent to this organization, then start the runner on the computer that should execute tasks. Any connected agent can work on tasks in this project.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if organizationSlug}
          <Button size="sm" href={workspaceOrganizationRoutes.providers(organizationSlug)}>
            Set up agent
          </Button>
        {/if}
        {#if canStartRunnerLocally}
          <Button
            variant="outline"
            size="sm"
            disabled={startingRunner}
            onclick={() => void startRunnerOnThisComputer()}
          >
            {#if startingRunner}<Spinner class="size-3.5" />{/if}
            {startingRunner ? 'Starting runner…' : 'Start runner on this computer'}
          </Button>
        {/if}
      </div>
      <details class="text-caption text-muted-foreground">
        <summary class="cursor-pointer select-none hover:text-foreground">Set up manually</summary>
        <pre class="m-0 mt-1.5 w-full overflow-x-auto rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-left font-mono text-caption leading-relaxed text-foreground">provon auth login
provon runner start</pre>
      </details>
    </div>
  {/if}
  <div class="flex w-full min-w-0 flex-col">
    <div class="flex min-w-0 flex-wrap items-center gap-1 rounded-t-[20px] bg-muted/80 px-2.5 pb-5 pt-2">
      <DropdownMenu.Root
        onOpenChange={(open) => {
          if (open) void refreshRunners();
        }}
      >
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              aria-label="Device for this task"
              title={selectedDevice
                ? `${selectedDevice.deviceName ?? selectedDevice.label} · ${selectedDevice.online ? 'Online' : 'Offline'}`
                : 'Select a device'}
              class={stripTriggerClass}
              disabled={submitting}
            >
              <Monitor class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 truncate">
                {selectedDevice?.label ?? 'Select device'}
              </span>
              {#if selectedDevice}
                <span
                  class="size-1.5 shrink-0 rounded-full {selectedDevice.online
                    ? 'bg-success'
                    : 'bg-muted-foreground'}"
                  aria-hidden="true"
                ></span>
              {/if}
              <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          align="start"
          side="bottom"
          sideOffset={6}
          class="z-(--z-popover) max-h-[min(24rem,var(--bits-dropdown-menu-content-available-height))] w-[min(18rem,calc(100vw-1.5rem))] p-1.5"
        >
          {#each devices as device (device.key)}
            <DropdownMenu.Item
              class={menuItemClass}
              title={device.deviceName ?? device.label}
              onclick={() => chooseDevice(device.key)}
            >
              <Monitor class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{device.label}</span>
              <span class="sr-only">{device.online ? 'Online' : 'Offline'}</span>
              <span
                class="size-1.5 shrink-0 rounded-full {device.online
                  ? 'bg-success'
                  : 'bg-muted-foreground'}"
                aria-hidden="true"
              ></span>
              <span class="flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
                {#if device.key === selectedDeviceKey}
                  <Check class="size-3.5 shrink-0 text-foreground" />
                {/if}
              </span>
            </DropdownMenu.Item>
          {:else}
            <p class="m-0 px-2.5 py-2 text-label text-muted-foreground">No devices</p>
          {/each}
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      {#if folders.length > 0 && canConfigureSourceFolders}
        <Popover.Root bind:open={foldersPopoverOpen}>
          <Popover.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                aria-label="Workspace"
                class={stripTriggerClass}
                title={folderTitle}
                disabled={updatingPrimary !== null || submitting}
              >
                <Folder class="size-3.5 shrink-0" aria-hidden="true" />
                <span class="min-w-0 truncate">{folderSummary}</span>
                {#if folders.length > 1}
                  <span class="shrink-0 text-muted-foreground">+{folders.length - 1}</span>
                {/if}
                <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content
            align="start"
            side="bottom"
            sideOffset={6}
            class="max-h-[min(22rem,var(--bits-popover-content-available-height))] w-[min(18rem,calc(100vw-1.5rem))] gap-0 overflow-hidden rounded-2xl border border-border/70 p-0"
          >
            <div class="flex h-11 shrink-0 items-center gap-2.5 px-4">
              <Search class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Input
                bind:value={folderQuery}
                aria-label="Search workspaces"
                placeholder="Search workspaces…"
                class="h-10 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-body shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:ring-0"
              />
            </div>
            <div class="mx-3 shrink-0 border-b border-border/70"></div>
            <div
              class="max-h-[max(4rem,calc(var(--bits-popover-content-available-height)-6rem))] shrink-0 overflow-x-hidden overflow-y-auto p-2"
              style:height={workspaceListHeight}
            >
              {#each visibleFolders as folder (folder.path)}
                <button
                  type="button"
                  aria-pressed={folder.primary}
                  title={folder.path}
                  class="flex min-h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset {folder.primary
                    ? 'bg-muted text-foreground'
                    : 'text-foreground hover:bg-muted/60'}"
                  onclick={() => void selectPrimaryFolder(folder.path)}
                >
                  <Folder class="size-4 shrink-0" aria-hidden="true" />
                  <span class="min-w-0 flex-1 truncate">{taskSourceFolderLabel(folder.path)}</span>
                </button>
              {:else}
                <p class="m-0 px-3 py-2 text-body text-muted-foreground">No matches</p>
              {/each}
            </div>
            <div class="mx-3 shrink-0 border-t border-border/70"></div>
            <div class="shrink-0 p-2">
              <button
                type="button"
                class="flex min-h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left text-body font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                onclick={() => {
                  foldersPopoverOpen = false;
                  foldersDialogOpen = true;
                }}
              >
                <Plus class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Add workspace</span>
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
      {:else if selectedDevice?.deviceId && canConfigureSourceFolders}
        <button
          type="button"
          aria-label="Choose workspace"
          class={stripTriggerClass}
          disabled={submitting}
          onclick={() => (foldersDialogOpen = true)}
        >
          <FolderPlus class="size-3.5 shrink-0" aria-hidden="true" />
          <span>Choose workspace</span>
        </button>
      {:else if selectedDevice?.deviceId}
        <span
          class="inline-flex h-7 items-center gap-1.5 px-2.5 text-label text-muted-foreground"
          title="A project admin must choose a folder for this computer in project settings."
        >
          <FolderPlus class="size-3.5 shrink-0" aria-hidden="true" />
          No folder
        </span>
      {/if}
    </div>

    <TaskPromptComposer
      bind:value={prompt}
      bind:submitting
      {placeholder}
      actionLabel={offlineSelected ? 'Queue task' : 'Send task'}
      submitEnabled={Boolean(runSelection?.model)}
      submitTooltip="Enter sends · Ctrl/⌘+Enter sends another"
      class="-mt-3"
      onSubmit={submitTask}
    >
      {#snippet top()}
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
      {/snippet}
      {#snippet actions()}
        {#if selectedDevice && runSelection}
          {#key selectedDevice.key}
            <TaskRunPicker
              runners={selectedDevice.runners}
              selection={runSelection}
              disabled={submitting}
              onSelect={chooseRunSelection}
            />
          {/key}
        {:else if selectedDevice}
          <span
            class="inline-flex h-7 items-center gap-1.5 px-2.5 text-label text-muted-foreground"
            title="Start the runner on this computer to send tasks to it."
          >
            No runner on this computer
          </span>
        {/if}
      {/snippet}
    </TaskPromptComposer>
  </div>

   {#if error}
    <div
      class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
      role="alert"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{error}</span>
    </div>
  {/if}
</div>

{#if canConfigureSourceFolders && selectedDevice?.deviceId}
  <Dialog.Root bind:open={foldersDialogOpen}>
    <Dialog.Content class="gap-0 rounded-xl p-7 sm:max-w-xl">
      <Dialog.Header>
        <Dialog.Title class="text-title-lg font-medium tracking-tight-title">New workspace</Dialog.Title>
      </Dialog.Header>
      {#key selectedDevice.deviceId}
        <TaskSourceFoldersForm
          {projectId}
          deviceId={selectedDevice.deviceId}
          deviceName={selectedDevice.deviceName ?? selectedDevice.label}
          allowLocalPicker={selectedDevice.local || localDevice?.deviceId === selectedDevice.deviceId}
          {folders}
          onSaved={handleSourceFoldersSaved}
        />
      {/key}
    </Dialog.Content>
  </Dialog.Root>
{/if}
