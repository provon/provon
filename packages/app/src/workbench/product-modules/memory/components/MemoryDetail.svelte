<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { apiClient } from '$lib/api/browser-client';
  import {
    deleteMemory,
    updateMemory,
    type MemoryKind,
    type MemoryRecord,
  } from '$lib/api/memories';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { MEMORY_KINDS } from '@provon/memory';
  import Brain from '@lucide/svelte/icons/brain';
  import Ban from '@lucide/svelte/icons/ban';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Pin from '@lucide/svelte/icons/pin';
  import Quote from '@lucide/svelte/icons/quote';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import { memoryKindBadgeVariant, memoryKindLabel } from './memory-view-model';

  let {
    projectId,
    initialMemory,
    embedded = false,
    onClose,
    onDeleted,
    onUpdated,
  }: {
    projectId: string;
    initialMemory: MemoryRecord;
    /** Rendered inside the list drawer: hides page chrome and routes navigation. */
    embedded?: boolean;
    onClose?: () => void;
    onDeleted?: (memoryId: string) => void;
    onUpdated?: (memory: MemoryRecord) => void;
  } = $props();

  let memory = $state<MemoryRecord>(untrack(() => initialMemory));
  let editing = $state(false);
  let saving = $state(false);
  let statusBusy = $state(false);
  let pinBusy = $state(false);
  let deleteOpen = $state(false);
  let deleting = $state(false);

  let kindDraft = $state<MemoryKind>(untrack(() => memory.kind));
  let titleDraft = $state(untrack(() => memory.title ?? ''));
  let contentDraft = $state(untrack(() => memory.content));
  let formError = $state('');

  // SvelteKit reuses this component across /memories/:id navigations; reset
  // local state when the loaded record changes.
  let hydratedId = $state(untrack(() => initialMemory.id));
  $effect(() => {
    if (hydratedId === initialMemory.id) return;
    hydratedId = initialMemory.id;
    memory = initialMemory;
    editing = false;
    kindDraft = initialMemory.kind;
    titleDraft = initialMemory.title ?? '';
    contentDraft = initialMemory.content;
    formError = '';
  });

  const breadcrumbLabel = $derived(memory.title?.trim() || memory.id);
  const titleText = $derived(memory.title?.trim() || memoryKindLabel(memory.kind));
  const detailHref = $derived(workspaceProjectRoutes.memory(projectId, memory.id));
  $effect(() => {
    if (embedded) return;
    setPageBreadcrumb({ label: breadcrumbLabel, pathname: page.url.pathname });
  });
  onDestroy(() => {
    if (!embedded) setPageBreadcrumb(null);
  });

  function startEdit(): void {
    kindDraft = memory.kind;
    titleDraft = memory.title ?? '';
    contentDraft = memory.content;
    formError = '';
    editing = true;
  }

  function cancelEdit(): void {
    editing = false;
    formError = '';
  }

  async function save(): Promise<void> {
    const content = contentDraft.trim();
    if (content.length < 8) {
      formError = 'Content must be at least 8 characters.';
      return;
    }
    saving = true;
    try {
      memory = await updateMemory(apiClient.withProject(projectId), memory.id, {
        kind: kindDraft,
        title: titleDraft.trim() ? titleDraft.trim() : null,
        content,
      });
      editing = false;
      onUpdated?.(memory);
      toast.success('Memory updated');
    } catch (cause) {
      formError = cause instanceof Error ? cause.message : 'Failed to save memory.';
    } finally {
      saving = false;
    }
  }

  async function toggleStatus(): Promise<void> {
    if (statusBusy) return;
    const nextStatus = memory.status === 'archived' ? 'active' : 'archived';
    statusBusy = true;
    try {
      memory = await updateMemory(apiClient.withProject(projectId), memory.id, {
        status: nextStatus,
      });
      onUpdated?.(memory);
      toast.success(nextStatus === 'archived' ? 'Memory archived' : 'Memory restored');
    } catch (cause) {
      toast.error('Failed to update memory status', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      statusBusy = false;
    }
  }

  async function togglePin(): Promise<void> {
    if (pinBusy) return;
    pinBusy = true;
    try {
      memory = await updateMemory(apiClient.withProject(projectId), memory.id, {
        pinned: !memory.pinned,
      });
      onUpdated?.(memory);
      toast.success(
        memory.pinned ? 'Memory pinned to agent context' : 'Memory unpinned from agent context',
      );
    } catch (cause) {
      toast.error('Failed to update memory pin', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      pinBusy = false;
    }
  }

  async function confirmDelete(): Promise<void> {
    deleting = true;
    try {
      await deleteMemory(apiClient.withProject(projectId), memory.id);
      toast.success('Memory deleted');
      onDeleted?.(memory.id);
      if (embedded) onClose?.();
      else await goto(workspaceProjectRoutes.memories(projectId));
    } catch (cause) {
      toast.error('Failed to delete memory', {
        description: cause instanceof Error ? cause.message : undefined,
      });
      deleting = false;
    }
  }

  function isQuestionCitation(citation: MemoryRecord['citations'][number]): boolean {
    return citation.conversationId.startsWith('question:');
  }

  function citationHref(citation: MemoryRecord['citations'][number]): string {
    return workspaceProjectRoutes.session(
      projectId,
      citation.conversationId || citation.traceId || '',
    );
  }
</script>

<svelte:head>
  {#if !embedded}
    <title>{breadcrumbLabel} · Memory · Provon</title>
  {/if}
</svelte:head>

{#snippet memoryBody()}
  {#if !editing && memory.status === 'archived'}
    <div
      class="flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning-muted p-3 text-label text-warning-muted-foreground"
      role="status"
    >
      <Ban class="mt-0.5 size-4 shrink-0" />
      <div class="min-w-0">
        <p class="m-0 font-semibold">This memory is archived</p>
        <p class="m-0 mt-0.5 text-caption leading-relaxed">
          It stays here for review but is excluded from agent retrieval and context. Restore it to
          make it active again.
        </p>
      </div>
    </div>
  {/if}
  {#if editing}
    <section class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
      <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
        <Pencil class="size-3 text-muted-foreground" />
        <span class="text-caption font-semibold text-foreground">Edit memory</span>
      </div>
      <div class="grid gap-3 p-3">
        <div class="grid gap-1.5">
          <Label for="memory-kind">Kind</Label>
          <div class="relative">
            <select
              id="memory-kind"
              class="h-8 w-full cursor-pointer appearance-none rounded-md border border-border/70 bg-background px-2 pr-7 text-label text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
              bind:value={kindDraft}
            >
              {#each MEMORY_KINDS as kind (kind)}
                <option value={kind}>{memoryKindLabel(kind)}</option>
              {/each}
            </select>
            <ChevronDown
              class="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
          </div>
        </div>
        <div class="grid gap-1.5">
          <Label for="memory-title">Title</Label>
          <Input id="memory-title" maxlength={160} bind:value={titleDraft} placeholder="Optional title" />
        </div>
        <div class="grid gap-1.5">
          <Label for="memory-content">Memory statement</Label>
          <Textarea id="memory-content" rows={6} maxlength={1000} bind:value={contentDraft} />
        </div>
        {#if formError}
          <p class="m-0 text-caption text-destructive">{formError}</p>
        {/if}
      </div>
    </section>
  {:else}
    <!-- Statement: the record's headline content, styled like Finding summary callouts. -->
    <div class="flex gap-2.5 rounded-md border border-border/40 bg-muted/10 p-3">
      <Brain class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <div class="text-label font-semibold text-foreground">Memory statement</div>
        <p class="m-0 mt-1 whitespace-pre-wrap text-label leading-relaxed text-muted-foreground">
          {memory.content}
        </p>
        {#if memory.topics.length > 0}
          <div class="mt-2.5 flex flex-wrap gap-1.5">
            {#each memory.topics as topic (topic)}
              <span
                class="rounded-full bg-background px-2 py-0.5 text-caption text-muted-foreground ring-1 ring-border/60"
              >
                {topic}
              </span>
            {/each}
          </div>
        {/if}
      </div>
    </div>

    <!-- Provenance facts -->
    <section class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
      <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
        <span class="text-caption font-semibold text-foreground">Details</span>
      </div>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 p-3">
        <div class="flex min-w-0 flex-col gap-0.5">
          <dt class="text-caption font-medium text-muted-foreground">Created</dt>
          <dd class="m-0 text-label font-medium text-foreground">{formatDate(memory.createdAt)}</dd>
        </div>
        <div class="flex min-w-0 flex-col gap-0.5">
          <dt class="text-caption font-medium text-muted-foreground">Updated</dt>
          <dd class="m-0 text-label font-medium text-foreground">{formatDate(memory.updatedAt)}</dd>
        </div>
      </dl>
    </section>

    <!-- Grounding citations -->
    <section class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
      <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
        <Quote class="size-3 text-muted-foreground" />
        <span class="text-caption font-semibold text-foreground">Grounding citations</span>
        <Badge variant="outline" class="ml-auto h-4 min-w-4 px-1.5 text-micro tabular-nums">
          {memory.citations.length}
        </Badge>
      </div>
      {#if memory.citations.length === 0}
        <p class="m-0 p-3 text-label text-muted-foreground">No citations recorded.</p>
      {:else}
        <div class="flex flex-col gap-2 p-3">
          {#each memory.citations as citation, index (citation.conversationId + index)}
            <div class="rounded-md border border-border/60 bg-muted/40 p-3">
              {#if citation.excerpt}
                <p class="m-0 flex gap-2 text-caption leading-relaxed text-muted-foreground">
                  <Quote class="mt-0.5 size-3.5 shrink-0" />
                  <span class="line-clamp-3">{citation.excerpt}</span>
                </p>
              {/if}
              {#if isQuestionCitation(citation)}
                <span
                  class="mt-2 inline-flex items-center gap-1 text-caption font-medium text-muted-foreground"
                >
                  From a team answer
                </span>
              {:else}
                <a
                  href={citationHref(citation)}
                  class="mt-2 inline-flex items-center gap-1 text-caption font-medium text-primary hover:underline"
                >
                  {citation.traceId ? 'View trace' : 'View conversation'}
                  <ExternalLink class="size-3" />
                </a>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </section>
  {/if}
{/snippet}

<div
  class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden {embedded
    ? 'bg-card'
    : 'gap-6 bg-background'}"
>
  {#if !embedded}
    <!-- Standalone page header: mirrors FindingDetailView presentation="page" -->
    <div class="flex shrink-0 items-center gap-2.5">
      <span
        class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground"
      >
        <Brain class="size-4" />
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <h1 class="min-w-0 truncate text-title-lg font-medium text-foreground">{titleText}</h1>
        <Badge variant={memoryKindBadgeVariant(memory.kind)} class="shrink-0 font-normal">
          {memoryKindLabel(memory.kind)}
        </Badge>
        {#if memory.pinned}
          <Badge variant="outline" class="shrink-0 font-normal">Pinned</Badge>
        {/if}
        {#if memory.status === 'archived'}
          <Badge variant="outline" class="shrink-0 font-normal">Archived</Badge>
        {/if}
      </div>
    </div>
  {/if}

  <div
    class="flex min-h-0 flex-1 flex-col overflow-hidden {embedded
      ? ''
      : 'rounded-lg border border-border bg-card'}"
  >
    {#if embedded}
      <!-- Drawer title strip: matches Finding / Trace drawers -->
      <div class="flex h-11 min-h-11 shrink-0 items-center gap-2.5 border-b border-border px-3">
        <span
          class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
        >
          <Brain class="size-3.5" />
        </span>
        <h2 class="min-w-0 truncate text-subhead font-semibold text-foreground">{titleText}</h2>
        <Badge variant={memoryKindBadgeVariant(memory.kind)} class="shrink-0 font-normal">
          {memoryKindLabel(memory.kind)}
        </Badge>
        {#if memory.pinned}
          <Badge variant="outline" class="shrink-0 font-normal">Pinned</Badge>
        {/if}
        {#if memory.status === 'archived'}
          <Badge variant="outline" class="shrink-0 font-normal">Archived</Badge>
        {/if}
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <Tooltip.Provider delayDuration={200}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon"
                    class="size-7"
                    href={detailHref}
                    aria-label="Open memory page"
                  >
                    <Maximize2 class="size-3.5" />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" class="z-50">Open memory page</Tooltip.Content>
            </Tooltip.Root>
          </Tooltip.Provider>
          <Tooltip.Provider delayDuration={200}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon"
                    class="size-7"
                    onclick={() => onClose?.()}
                    aria-label="Close memory detail"
                  >
                    <X class="size-4" />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="bottom" class="z-50">Close</Tooltip.Content>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      </div>
    {/if}

    <!-- Scrollable body: single vertical flow -->
    <div class="min-h-0 flex-1 overflow-y-auto bg-card">
      <div class="flex flex-col gap-4 p-4">
        {@render memoryBody()}
      </div>
    </div>

    <!-- Action footer shared by drawer and standalone page -->
    <div
      class="flex flex-none flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-4 py-3"
    >
      {#if editing}
        <div class="ml-auto flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 text-label text-muted-foreground"
            onclick={cancelEdit}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button size="sm" class="h-7 gap-1.5 text-label" onclick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      {:else}
        <div class="ml-auto flex items-center gap-1.5">
          <Button
            variant={memory.pinned ? 'outline' : 'ghost'}
            size="sm"
            class="h-7 gap-1.5 text-label {memory.pinned
              ? 'text-foreground'
              : 'text-muted-foreground'}"
            onclick={() => void togglePin()}
            disabled={pinBusy}
            title={memory.pinned
              ? 'Pinned memories are injected first; click to unpin'
              : 'Pin this memory so it stays at the top of the injected context'}
          >
            <Pin class="size-3.5" />
            {pinBusy ? 'Updating…' : memory.pinned ? 'Pinned' : 'Pin'}
          </Button>
          <Button
            variant={memory.status === 'archived' ? 'outline' : 'ghost'}
            size="sm"
            class="h-7 gap-1.5 text-label {memory.status === 'archived'
              ? 'text-success hover:bg-success/10'
              : 'text-muted-foreground hover:bg-warning/10 hover:text-warning'}"
            onclick={() => void toggleStatus()}
            disabled={statusBusy}
            title={memory.status === 'archived'
              ? 'Restore this memory so agents can use it again'
              : 'Archive this memory: keep it for review but stop agents from using it'}
          >
            {#if memory.status === 'archived'}
              <RotateCcw class="size-3.5" />
              {statusBusy ? 'Restoring…' : 'Restore'}
            {:else}
              <Ban class="size-3.5" />
              {statusBusy ? 'Updating…' : 'Archive'}
            {/if}
          </Button>
          <Button
            variant="outline"
            size="sm"
            class="h-7 gap-1.5 text-label"
            onclick={startEdit}
          >
            <Pencil class="size-3.5" />
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 text-label text-destructive hover:bg-destructive/10 hover:text-destructive"
            onclick={() => (deleteOpen = true)}
          >
            <Trash2 class="size-3.5" />
            Delete
          </Button>
        </div>
      {/if}
    </div>
  </div>
</div>

<AlertDialog.Root open={deleteOpen} onOpenChange={(open) => !open && (deleteOpen = false)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Delete this memory?</AlertDialog.Title>
      <AlertDialog.Description>
        This permanently deletes the memory for everyone on the project. This cannot be undone.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={deleting}>Cancel</AlertDialog.Cancel>
      <AlertDialog.Action
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
        disabled={deleting}
        onclick={confirmDelete}
      >
        {deleting ? 'Deleting…' : 'Delete memory'}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
