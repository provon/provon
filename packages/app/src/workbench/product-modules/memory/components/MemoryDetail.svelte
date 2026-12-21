<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import { apiClient } from '$lib/api/browser-client';
  import {
    deleteMemory,
    updateMemory,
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
  import Brain from '@lucide/svelte/icons/brain';
  import Ban from '@lucide/svelte/icons/ban';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import FileText from '@lucide/svelte/icons/file-text';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Quote from '@lucide/svelte/icons/quote';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';
  import { toast } from 'svelte-sonner';
  import {
    formatConfidence,
    memoryKindBadgeVariant,
    memoryKindLabel,
  } from './memory-view-model';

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
  let deleteOpen = $state(false);
  let deleting = $state(false);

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
    const nextStatus = memory.status === 'invalid' ? 'active' : 'invalid';
    statusBusy = true;
    try {
      memory = await updateMemory(apiClient.withProject(projectId), memory.id, {
        status: nextStatus,
      });
      onUpdated?.(memory);
      toast.success(nextStatus === 'invalid' ? 'Memory moved to Inactive' : 'Memory reactivated');
    } catch (cause) {
      toast.error('Failed to update memory status', {
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      statusBusy = false;
    }
  }

  async function confirmDelete(): Promise<void> {
    deleting = true;
    try {
      await deleteMemory(apiClient.withProject(projectId), memory.id);
      toast.success('Memory forgotten');
      onDeleted?.(memory.id);
      if (embedded) onClose?.();
      else await goto(workspaceProjectRoutes.memories(projectId));
    } catch (cause) {
      toast.error('Failed to forget memory', {
        description: cause instanceof Error ? cause.message : undefined,
      });
      deleting = false;
    }
  }

  function isLocalCitation(citation: MemoryRecord['citations'][number]): boolean {
    return citation.conversationId.startsWith('local:');
  }

  function citationHref(citation: MemoryRecord['citations'][number]): string {
    if (citation.traceId) {
      return workspaceProjectRoutes.trace(projectId, citation.traceId);
    }
    return workspaceProjectRoutes.conversations(projectId, citation.conversationId);
  }
</script>

<svelte:head>
  {#if !embedded}
    <title>{breadcrumbLabel} · Memory · Provon</title>
  {/if}
</svelte:head>

{#snippet memoryBody()}
  {#if !editing && memory.status === 'invalid'}
    <div
      class="flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning-muted p-3 text-label text-warning-muted-foreground"
      role="status"
    >
      <Ban class="mt-0.5 size-4 shrink-0" />
      <div class="min-w-0">
        <p class="m-0 font-semibold">This memory is inactive</p>
        <p class="m-0 mt-0.5 text-caption leading-relaxed">
          It stays here for review but is excluded from agent retrieval and context. Reactivate it
          to make it active again.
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
        <span class="text-caption font-semibold text-foreground">Provenance</span>
      </div>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 p-3">
        <div class="col-span-2 flex min-w-0 flex-col gap-0.5">
          <dt class="text-caption font-medium text-muted-foreground">Rule</dt>
          <dd class="m-0 truncate font-mono text-label font-medium text-foreground" title={memory.ruleId}>
            {memory.ruleId}
          </dd>
        </div>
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
              {#if isLocalCitation(citation)}
                <span
                  class="mt-2 inline-flex items-center gap-1 text-caption font-medium text-muted-foreground"
                >
                  <FileText class="size-3" />
                  From workspace MEMORY.md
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
        <Badge variant="outline" class="shrink-0 font-normal">
          Confidence {formatConfidence(memory.confidence)}
        </Badge>
        {#if memory.revision > 1}
          <Badge variant="secondary" class="shrink-0 font-normal">
            Revision {memory.revision}
          </Badge>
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
        <Badge variant="outline" class="shrink-0 font-normal">
          Confidence {formatConfidence(memory.confidence)}
        </Badge>
        {#if memory.revision > 1}
          <Badge variant="secondary" class="shrink-0 font-normal">Revision {memory.revision}</Badge>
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
            variant={memory.status === 'invalid' ? 'outline' : 'ghost'}
            size="sm"
            class="h-7 gap-1.5 text-label {memory.status === 'invalid'
              ? 'text-success hover:bg-success/10'
              : 'text-muted-foreground hover:bg-warning/10 hover:text-warning'}"
            onclick={() => void toggleStatus()}
            disabled={statusBusy}
            title={memory.status === 'invalid'
              ? 'Reactivate this memory so agents can use it again'
              : 'Move this memory to Inactive: keep it for review but stop agents from using it'}
          >
            {#if memory.status === 'invalid'}
              <RotateCcw class="size-3.5" />
              {statusBusy ? 'Reactivating…' : 'Reactivate'}
            {:else}
              <Ban class="size-3.5" />
              {statusBusy ? 'Updating…' : 'Deactivate'}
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
            Forget
          </Button>
        </div>
      {/if}
    </div>
  </div>
</div>

<AlertDialog.Root open={deleteOpen} onOpenChange={(open) => !open && (deleteOpen = false)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Forget this memory?</AlertDialog.Title>
      <AlertDialog.Description>
        This permanently deletes the memory and records a deletion tombstone; the exact wording cannot
        be revived by extraction or sync. Reword it to keep a related fact.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={deleting}>Cancel</AlertDialog.Cancel>
      <AlertDialog.Action
        class="bg-destructive text-destructive-foreground hover:bg-destructive/90"
        disabled={deleting}
        onclick={confirmDelete}
      >
        {deleting ? 'Deleting…' : 'Forget memory'}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
