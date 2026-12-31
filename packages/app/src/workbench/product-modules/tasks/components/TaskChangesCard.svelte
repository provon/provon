<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import FileText from '@lucide/svelte/icons/file-text';
  import type { TaskChangedFile, TaskChanges } from '@provon/tasks/tasks';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import * as Select from '$lib/components/ui/select';
  import * as Sheet from '$lib/components/ui/sheet';
  import TaskFileDiff from './TaskFileDiff.svelte';

  let { changes }: { changes: TaskChanges } = $props();

  let open = $state(false);
  let selected = $state(0);
  let split = $state(false);
  let wrap = $state(false);
  let listExpanded = $state(false);

  const files = $derived(changes.files);
  const singleFile = $derived(files.length === 1 ? files[0] : undefined);
  const currentFile = $derived(files[selected] ?? files[0] ?? null);
  const listFoldable = $derived(files.length > 4);
  const displayed = $derived(
    !listFoldable || listExpanded ? files.map((file, index) => ({ file, index })) : files.slice(0, 4).map((file, index) => ({ file, index })),
  );
  const title = $derived(
    singleFile
      ? `Changed ${basename(singleFile.path)}`
      : `Changed ${changes.total} ${changes.total === 1 ? 'file' : 'files'}`,
  );
  const hasLineCounts = $derived(files.some((file) => file.status === undefined));
  const totalSize = $derived(
    files.reduce((sum, file) => sum + (typeof file.size === 'number' ? file.size : 0), 0),
  );

  function basename(path: string): string {
    const parts = path.split('/');
    return parts[parts.length - 1] || path;
  }

  function statusLabel(status: 'added' | 'modified' | 'deleted'): string {
    if (status === 'added') return 'Added';
    if (status === 'deleted') return 'Removed';
    return 'Modified';
  }

  function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round((bytes / 1024) * 10) / 10} KB`;
    if (bytes < 1024 * 1024 * 1024) {
      return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
    }
    return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
  }

  function openReview(index: number): void {
    selected = Math.min(Math.max(index, 0), Math.max(files.length - 1, 0));
    open = true;
  }
</script>

{#snippet counts(value: { added: number; deleted: number; binary?: boolean; oversized?: boolean; status?: 'added' | 'modified' | 'deleted'; size?: number })}
  {#if value.status}
    <span class="text-caption text-muted-foreground">{statusLabel(value.status)}</span>
    {#if typeof value.size === 'number'}
      <span class="font-mono text-caption text-muted-foreground tabular-nums">{formatFileSize(value.size)}</span>
    {/if}
  {:else if value.binary}
    <span class="text-caption text-muted-foreground">binary</span>
  {:else if value.oversized}
    <span class="text-caption text-muted-foreground">too large</span>
  {:else}
    <span class="font-mono text-caption text-success-muted-foreground tabular-nums">+{value.added}</span>
    <span class="font-mono text-caption text-destructive-muted-foreground tabular-nums">-{value.deleted}</span>
  {/if}
{/snippet}

{#snippet filePreview(file: TaskChangedFile)}
  <div
    class="w-[30rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover"
  >
    <div class="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
      <span class="min-w-0 truncate font-mono text-caption text-muted-foreground">{file.path}</span>
      <span class="inline-flex shrink-0 items-center gap-1.5">{@render counts(file)}</span>
    </div>
    <div class="max-h-80 overflow-auto">
      <TaskFileDiff file={file} split={false} wrap={false} />
    </div>
  </div>
{/snippet}

{#snippet headerContent()}
  <FileText class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  <span class="min-w-0 flex-1 truncate text-label font-medium text-foreground">{title}</span>
  <span class="inline-flex shrink-0 items-center gap-1.5">
    {#if singleFile?.status}
      {@render counts(singleFile)}
    {:else if hasLineCounts}
      {@render counts(
        singleFile ?? {
          added: changes.added,
          deleted: changes.deleted,
          oversized: files.every((file) => file.oversized === true),
        },
      )}
    {:else if totalSize > 0}
      <span class="font-mono text-caption text-muted-foreground tabular-nums">{formatFileSize(totalSize)}</span>
    {/if}
  </span>
{/snippet}

{#if files.length > 0}
  <div class="flex flex-col overflow-hidden rounded-lg border border-border-subtle bg-muted/10">
    {#if singleFile}
      <HoverCard.Root openDelay={500} closeDelay={120}>
        <HoverCard.Trigger>
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              class="flex w-full items-center gap-2.5 border-0 bg-muted/40 px-3 py-2 text-left transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              aria-label={`Review changes to ${singleFile.path}`}
              onclick={() => openReview(0)}
            >
              {@render headerContent()}
            </button>
          {/snippet}
        </HoverCard.Trigger>
        <HoverCard.Content
          side="bottom"
          align="center"
          sideOffset={6}
          class="w-auto rounded-xl p-0"
        >
          {@render filePreview(singleFile)}
        </HoverCard.Content>
      </HoverCard.Root>
    {:else}
      <button
        type="button"
        class="flex w-full items-center gap-2.5 border-0 bg-muted/40 px-3 py-2 text-left transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        aria-label="Review changed files"
        onclick={() => openReview(0)}
      >
        {@render headerContent()}
      </button>
    {/if}

    {#if files.length > 1}
      <ul class="m-0 list-none border-t border-border-subtle p-0">
        {#each displayed as entry (entry.file.path)}
          <li class="border-b border-border-subtle last:border-b-0">
            <HoverCard.Root openDelay={500} closeDelay={120}>
              <HoverCard.Trigger>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    class="flex w-full items-center justify-between gap-3 border-0 bg-transparent px-4 py-1.5 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset"
                    aria-label={`Review changes to ${entry.file.path}`}
                    onclick={() => openReview(entry.index)}
                  >
                    <span class="min-w-0 truncate text-caption text-muted-foreground">
                      {entry.file.path}
                    </span>
                    <span class="inline-flex shrink-0 items-center gap-1.5">
                      {@render counts(entry.file)}
                    </span>
                  </button>
                {/snippet}
              </HoverCard.Trigger>
              <HoverCard.Content
                side="bottom"
                align="center"
                sideOffset={6}
                class="w-auto rounded-xl p-0"
              >
                {@render filePreview(entry.file)}
              </HoverCard.Content>
            </HoverCard.Root>
          </li>
        {/each}
      </ul>
      {#if listFoldable}
        <button
          type="button"
          class="flex w-full items-center gap-1 border-0 border-t border-border-subtle bg-transparent px-4 py-2 text-left text-caption text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset"
          aria-expanded={listExpanded}
          onclick={() => (listExpanded = !listExpanded)}
        >
          <span>{listExpanded ? 'Collapse' : `All ${files.length} files`}</span>
          {#if listExpanded}
            <ChevronUp class="size-3.5" aria-hidden="true" />
          {:else}
            <ChevronDown class="size-3.5" aria-hidden="true" />
          {/if}
        </button>
      {/if}
    {/if}
  </div>

  <Sheet.Root bind:open>
    <Sheet.Content
      side="right"
      class="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
    >
      <Sheet.Header class="sr-only">
        <Sheet.Title>Changed files</Sheet.Title>
        <Sheet.Description>Review the files changed by this task.</Sheet.Description>
      </Sheet.Header>
      <div class="flex h-full min-h-0 flex-col">
        <div class="flex items-center gap-2 border-b border-border px-4 py-3 pr-12">
          {#if currentFile}
            <div class="min-w-0 flex-1">
              {#if files.length > 1}
                <Select.Root
                  type="single"
                  value={String(selected)}
                  onValueChange={(value) => {
                    if (value) selected = Number(value);
                  }}
                >
                  <Select.Trigger
                    size="sm"
                    class="h-8 max-w-full gap-1.5 border-border/70 bg-muted/30 px-2.5 font-mono text-caption shadow-none"
                  >
                    <span class="truncate">{currentFile.path}</span>
                  </Select.Trigger>
                  <Select.Content class="min-w-80 max-w-[min(90vw,32rem)]">
                    {#each files as file, index (file.path)}
                      <Select.Item value={String(index)} class="text-label">
                        <span class="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span class="truncate font-mono text-caption">{file.path}</span>
                          <span class="inline-flex shrink-0 items-center gap-1.5">
                            {@render counts(file)}
                          </span>
                        </span>
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              {:else}
                <span class="block truncate font-mono text-label text-foreground">
                  {currentFile.path}
                </span>
              {/if}
            </div>
            <span class="inline-flex shrink-0 items-center gap-1.5">
              {@render counts(currentFile)}
            </span>
            <div class="flex shrink-0 items-center gap-1">
              <button
                type="button"
                class="inline-flex h-7 items-center rounded-full px-2 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                aria-pressed={split}
                onclick={() => (split = !split)}
              >
                {split ? 'Unified' : 'Split'}
              </button>
              <button
                type="button"
                class="inline-flex h-7 items-center rounded-full px-2 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                aria-pressed={wrap}
                onclick={() => (wrap = !wrap)}
              >
                {wrap ? 'No wrap' : 'Wrap'}
              </button>
            </div>
          {/if}
        </div>
        <div class="min-h-0 flex-1 overflow-auto">
          {#if currentFile}
            <TaskFileDiff file={currentFile} {split} {wrap} />
          {:else}
            <p class="m-0 p-4 text-label text-muted-foreground">Choose a file to review.</p>
          {/if}
        </div>
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
