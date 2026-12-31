<script lang="ts">
  import { untrack } from 'svelte';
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
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Spinner } from '$lib/components/ui/spinner';
  import { getDesktopHost } from '$lib/desktop-host';

  let {
    projectId,
    deviceId,
    folders: savedFolders,
    onSaved,
  }: {
    projectId: string;
    deviceId: string;
    folders: TaskSourceFolder[];
    onSaved: () => void | Promise<void>;
  } = $props();

  const desktopHost = getDesktopHost();
  const canPickFolders = typeof desktopHost?.sourceFolders?.pick === 'function';

  let folders = $state<TaskSourceFolder[]>(
    untrack(() => savedFolders.map((folder) => ({ ...folder }))),
  );
  const atLimit = $derived(folders.length >= MAX_TASK_SOURCE_FOLDERS);
  let addingPath = $state(false);
  let pathDraft = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);

  function appendPaths(paths: readonly string[]): void {
    const next = folders.map((folder) => ({ ...folder }));
    const seen = new Set(next.map((folder) => folder.path));
    for (const raw of paths) {
      if (next.length >= MAX_TASK_SOURCE_FOLDERS) break;
      const path = raw.trim();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      next.push({ path, primary: next.length === 0 });
    }
    folders = next;
  }

  async function addFolder(): Promise<void> {
    error = null;
    if (!canPickFolders) {
      addingPath = true;
      return;
    }
    try {
      const picked = await desktopHost!.sourceFolders!.pick();
      appendPaths(picked);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not open the folder picker.';
    }
  }

  function addTypedPath(): void {
    const path = pathDraft.trim();
    if (!path) return;
    appendPaths([path]);
    pathDraft = '';
    addingPath = false;
  }

  function removeFolder(index: number): void {
    const next = folders
      .filter((_, candidate) => candidate !== index)
      .map((folder) => ({ ...folder }));
    if (next.length > 0 && !next.some((folder) => folder.primary)) {
      next[0]!.primary = true;
    }
    folders = next;
  }

  function makePrimary(index: number): void {
    folders = folders.map((folder, candidate) => ({
      ...folder,
      primary: candidate === index,
    }));
  }

  async function save(): Promise<void> {
    if (saving || folders.length === 0) return;
    saving = true;
    error = null;
    try {
      await updateTaskSourceFolders(apiClient.withProject(projectId), deviceId, folders);
      await onSaved();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not save the project folders.';
    } finally {
      saving = false;
    }
  }
</script>

<div class="flex flex-col gap-3">
  <span class="text-body font-medium text-foreground">Working folders</span>

  <div class="overflow-hidden rounded-lg border border-border bg-card">
    {#each folders as folder, index (folder.path)}
      <div class="flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
        <Folder class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <p class="m-0 truncate text-label font-medium text-foreground">
            {taskSourceFolderLabel(folder.path)}
          </p>
          <p class="m-0 truncate text-caption text-muted-foreground" title={folder.path}>
            {folder.path}
          </p>
        </div>
        {#if folder.primary}
          <Badge variant="secondary" class="shrink-0 font-normal">Primary</Badge>
        {:else}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="shrink-0"
            onclick={() => makePrimary(index)}
          >
            Make primary
          </Button>
        {/if}
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          aria-label={`Remove ${folder.path}`}
          onclick={() => removeFolder(index)}
        >
          <X class="size-3.5" aria-hidden="true" />
        </button>
      </div>
    {/each}
    {#if addingPath}
      <div
        class="flex items-center gap-2 px-3 py-2 {folders.length > 0 ? 'border-t border-border' : ''}"
      >
        <Input
          bind:value={pathDraft}
          placeholder="/path/to/folder"
          aria-label="Folder path"
          maxlength={1024}
          onkeydown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            addTypedPath();
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!pathDraft.trim()}
          onclick={addTypedPath}
        >
          Add
        </Button>
      </div>
    {:else if folders.length === 0}
      <button
        type="button"
        class="flex w-full items-center justify-center gap-2 px-3 py-4 text-label font-medium text-foreground transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={atLimit}
        onclick={() => void addFolder()}
      >
        <FolderPlus class="size-4 shrink-0" aria-hidden="true" />
        <span>{atLimit ? `Up to ${MAX_TASK_SOURCE_FOLDERS} folders` : 'Add folder'}</span>
      </button>
    {:else}
      <button
        type="button"
        class="flex w-full items-center gap-2 border-t border-border px-3 py-2 text-left text-label text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={atLimit}
        onclick={() => void addFolder()}
      >
        <FolderPlus class="size-4 shrink-0" aria-hidden="true" />
        <span>{atLimit ? `Up to ${MAX_TASK_SOURCE_FOLDERS} folders` : 'Add folder'}</span>
      </button>
    {/if}
  </div>

  {#if error}
    <p class="m-0 break-words text-label text-destructive" role="alert">{error}</p>
  {/if}

  <div class="flex justify-end">
    <Button type="submit" disabled={saving || folders.length === 0} onclick={() => void save()}>
      {#if saving}
        <Spinner class="size-3.5" />
      {/if}
      {saving ? 'Saving…' : 'Save folders'}
    </Button>
  </div>
</div>
