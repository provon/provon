<script lang="ts">
  import Folder from '@lucide/svelte/icons/folder';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import X from '@lucide/svelte/icons/x';
  import {
    MAX_TASK_SOURCE_FOLDERS,
    taskSourceFolderLabel,
    type TaskSourceFolder,
  } from '@provon/tasks/tasks';
  import { updateTaskSourceFolders } from '$lib/api/tasks';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Spinner } from '$lib/components/ui/spinner';
  import { getDesktopHost } from '$lib/desktop-host';

  let {
    projectId,
    deviceId,
    deviceName = null,
    allowLocalPicker = true,
    folders: savedFolders,
    onSaved,
  }: {
    projectId: string;
    deviceId: string;
    deviceName?: string | null;
    allowLocalPicker?: boolean;
    folders: TaskSourceFolder[];
    onSaved: () => void | Promise<void>;
  } = $props();

  const desktopHost = getDesktopHost();
  const canPickFolders = $derived(
    allowLocalPicker && typeof desktopHost?.sourceFolders?.pick === 'function',
  );
  const folderHostLabel = $derived(
    canPickFolders ? 'this computer' : (deviceName ?? 'that computer'),
  );

  let selectedPath = $state('');
  let addingPath = $state(false);
  let pathDraft = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);

  const workspaceName = $derived(selectedPath ? taskSourceFolderLabel(selectedPath) : '');
  const existingFolder = $derived(
    savedFolders.find((folder) => folder.path === selectedPath) ?? null,
  );
  const atLimit = $derived(savedFolders.length >= MAX_TASK_SOURCE_FOLDERS && !existingFolder);

  async function addFolder(): Promise<void> {
    error = null;
    if (!canPickFolders) {
      pathDraft = selectedPath;
      addingPath = true;
      return;
    }
    try {
      const picked = await desktopHost!.sourceFolders!.pick();
      const path = picked[0]?.trim() ?? '';
      if (path) selectedPath = path;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not open the folder picker.';
    }
  }

  function addTypedPath(): void {
    const path = pathDraft.trim();
    if (!path) return;
    selectedPath = path;
    pathDraft = '';
    addingPath = false;
  }

  function clearFolder(): void {
    selectedPath = '';
    pathDraft = '';
    addingPath = false;
    error = null;
  }

  async function save(): Promise<void> {
    if (saving || !selectedPath || atLimit) return;
    saving = true;
    error = null;
    const folders = [
      ...savedFolders
        .filter((folder) => folder.path !== selectedPath)
        .map((folder) => ({ ...folder, primary: false })),
      { path: selectedPath, primary: true },
    ];
    try {
      await updateTaskSourceFolders(apiClient.withProject(projectId), deviceId, folders);
      await onSaved();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not create the workspace.';
    } finally {
      saving = false;
    }
  }
</script>

<div class="mt-7 flex flex-col gap-6">
  {#if selectedPath}
    <div class="flex flex-col gap-2.5">
      <label for="new-workspace-name" class="text-body font-medium text-foreground">
        Workspace name
      </label>
      <div class="relative">
        <Folder
          class="pointer-events-none absolute top-1/2 left-4 size-4.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          id="new-workspace-name"
          value={workspaceName}
          readonly
          class="h-12 rounded-xl border-border pl-11 text-subhead shadow-none"
        />
      </div>
    </div>
  {/if}

  <div class="flex flex-col gap-2.5">
    <span class="text-body font-medium text-foreground">Source folder</span>
    <div
      class="flex min-h-36 flex-col items-center justify-center gap-3 rounded-xl border border-border/70 bg-card p-4"
    >
      {#if addingPath}
        <Input
          bind:value={pathDraft}
          placeholder="/path/to/folder"
          aria-label="Workspace folder path"
          maxlength={1024}
          class="h-10"
          onkeydown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            addTypedPath();
          }}
        />
      {:else if selectedPath}
        <div class="flex w-full min-w-0 items-center gap-3 rounded-lg bg-muted/50 px-3 py-2.5">
          <Folder class="size-4.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="m-0 truncate text-label font-medium text-foreground">{workspaceName}</p>
            <p class="m-0 mt-0.5 truncate text-caption text-muted-foreground" title={selectedPath}>
              {selectedPath}
            </p>
          </div>
          <button
            type="button"
            class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            aria-label="Remove source folder"
            onclick={clearFolder}
          >
            <X class="size-3.5" aria-hidden="true" />
          </button>
        </div>
      {:else}
        <p class="m-0 text-body font-medium text-muted-foreground">
          {canPickFolders
            ? 'Add a folder on this computer'
            : `Enter a folder path on ${folderHostLabel}`}
        </p>
      {/if}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={atLimit || (addingPath && !pathDraft.trim())}
        onclick={addingPath ? addTypedPath : () => void addFolder()}
      >
        <FolderPlus class="size-4 shrink-0" aria-hidden="true" />
        {atLimit
          ? `Up to ${MAX_TASK_SOURCE_FOLDERS} workspaces`
          : addingPath
            ? 'Add'
            : selectedPath
              ? 'Change'
              : canPickFolders
                ? 'Add'
                : 'Enter path'}
      </Button>
    </div>
  </div>

  {#if error}
    <p class="m-0 break-words text-label text-destructive" role="alert">{error}</p>
  {/if}

  <div class="flex justify-end pt-1">
    <Button
      type="button"
      class="px-5"
      aria-busy={saving}
      disabled={saving || !selectedPath || addingPath || atLimit}
      onclick={() => void save()}
    >
      {#if saving}
        <Spinner class="size-3.5" />
      {/if}
      {existingFolder ? 'Use workspace' : 'Create workspace'}
    </Button>
  </div>
</div>
