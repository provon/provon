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
    type MemoryStatus,
  } from '$lib/api/memories';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Select from '$lib/components/ui/select';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import Brain from '@lucide/svelte/icons/brain';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Quote from '@lucide/svelte/icons/quote';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import { toast } from 'svelte-sonner';
  import {
    effectiveMemoryStatus,
    formatConfidence,
    memoryKindBadgeVariant,
    memoryKindLabel,
    memoryStatusBadgeVariant,
    memoryStatusLabel,
  } from './memory-view-model';

  let { projectId, initialMemory }: { projectId: string; initialMemory: MemoryRecord } = $props();

  let memory = $state<MemoryRecord>(untrack(() => initialMemory));
  let editing = $state(false);
  let saving = $state(false);
  let deleteOpen = $state(false);
  let deleting = $state(false);

  let titleDraft = $state(untrack(() => memory.title ?? ''));
  let contentDraft = $state(untrack(() => memory.content));
  let statusDraft = $state<MemoryStatus>(untrack(() => memory.status));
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
    statusDraft = initialMemory.status;
    formError = '';
  });

  const breadcrumbLabel = $derived(memory.title?.trim() || memory.id);
  $effect(() => {
    setPageBreadcrumb({ label: breadcrumbLabel, pathname: page.url.pathname });
  });
  onDestroy(() => setPageBreadcrumb(null));

  function startEdit(): void {
    titleDraft = memory.title ?? '';
    contentDraft = memory.content;
    statusDraft = memory.status;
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
        status: statusDraft,
      });
      editing = false;
      toast.success('Memory updated');
    } catch (cause) {
      formError = cause instanceof Error ? cause.message : 'Failed to save memory.';
    } finally {
      saving = false;
    }
  }

  async function confirmDelete(): Promise<void> {
    deleting = true;
    try {
      await deleteMemory(apiClient.withProject(projectId), memory.id);
      toast.success('Memory forgotten');
      await goto(workspaceProjectRoutes.memories(projectId));
    } catch (cause) {
      toast.error('Failed to forget memory', {
        description: cause instanceof Error ? cause.message : undefined,
      });
      deleting = false;
    }
  }

  function citationHref(citation: MemoryRecord['citations'][number]): string {
    if (citation.traceId) {
      return workspaceProjectRoutes.trace(projectId, citation.traceId);
    }
    return workspaceProjectRoutes.conversations(projectId, citation.conversationId);
  }
</script>

<svelte:head>
  <title>{breadcrumbLabel} · Memory · Provon</title>
</svelte:head>

<div class="h-full overflow-y-auto bg-background px-6 py-6">
  <div class="mx-auto flex max-w-4xl flex-col gap-5">
    <div class="flex items-center justify-between gap-3">
      <Button
        variant="ghost"
        size="sm"
        onclick={() => goto(workspaceProjectRoutes.memories(projectId))}
      >
        <ArrowLeft class="size-4" />
        All memories
      </Button>
      <div class="flex items-center gap-2">
        {#if !editing}
          <Button variant="outline" size="sm" onclick={startEdit}>
            <Pencil class="size-4" />
            Edit
          </Button>
          <Button
            variant="outline"
            size="sm"
            class="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onclick={() => (deleteOpen = true)}
          >
            <Trash2 class="size-4" />
            Forget
          </Button>
        {/if}
      </div>
    </div>

    <article class="rounded-xl border border-border bg-card p-6 shadow-sm">
      <div class="flex flex-wrap items-center gap-2">
        <span class="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Brain class="size-5" />
        </span>
        <Badge variant={memoryKindBadgeVariant(memory.kind)}>
          {memoryKindLabel(memory.kind)}
        </Badge>
        <Badge variant={memoryStatusBadgeVariant(effectiveMemoryStatus(memory))}>
          {memoryStatusLabel(effectiveMemoryStatus(memory))}
        </Badge>
        <Badge variant="outline">Confidence {formatConfidence(memory.confidence)}</Badge>
        {#if memory.revision > 1}
          <Badge variant="secondary">Revision {memory.revision}</Badge>
        {/if}
      </div>

      {#if editing}
        <div class="mt-5 grid gap-4">
          <div class="grid gap-2">
            <Label for="memory-title">Title</Label>
            <Input id="memory-title" maxlength={160} bind:value={titleDraft} placeholder="Optional title" />
          </div>
          <div class="grid gap-2">
            <Label for="memory-content">Memory statement</Label>
            <Textarea id="memory-content" rows={6} maxlength={1000} bind:value={contentDraft} />
          </div>
          <div class="grid max-w-xs gap-2">
            <Label for="memory-status">Status</Label>
            <Select.Root
              type="single"
              value={statusDraft}
              onValueChange={(value: string) => (statusDraft = value as MemoryStatus)}
            >
              <Select.Trigger id="memory-status">
                {memoryStatusLabel(statusDraft)}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="active">Active</Select.Item>
                <Select.Item value="superseded">Superseded</Select.Item>
                <Select.Item value="expired">Expired</Select.Item>
              </Select.Content>
            </Select.Root>
          </div>
          {#if formError}
            <p class="text-body text-destructive">{formError}</p>
          {/if}
          <div class="flex justify-end gap-2">
            <Button variant="outline" onclick={cancelEdit} disabled={saving}>Cancel</Button>
            <Button onclick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button>
          </div>
        </div>
      {:else}
        <h1 class="mt-4 text-title-lg font-semibold tracking-tight">
          {memory.title?.trim() || memoryKindLabel(memory.kind)}
        </h1>
        <p class="mt-3 whitespace-pre-wrap text-subhead leading-relaxed text-foreground">
          {memory.content}
        </p>

        {#if memory.topics.length > 0}
          <div class="mt-4 flex flex-wrap gap-1.5">
            {#each memory.topics as topic (topic)}
              <span class="rounded-full bg-muted px-2.5 py-0.5 text-caption text-muted-foreground">
                {topic}
              </span>
            {/each}
          </div>
        {/if}
      {/if}
    </article>

    <section class="grid gap-3 sm:grid-cols-2">
      <div class="rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 class="text-caption font-medium uppercase tracking-wide text-muted-foreground">Provenance</h2>
        <dl class="mt-3 grid gap-2 text-body">
          <div class="flex justify-between gap-3">
            <dt class="text-muted-foreground">Rule</dt>
            <dd class="truncate font-mono text-caption">{memory.ruleId}</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-muted-foreground">Created</dt>
            <dd>{formatDate(memory.createdAt)}</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-muted-foreground">Updated</dt>
            <dd>{formatDate(memory.updatedAt)}</dd>
          </div>
          <div class="flex justify-between gap-3">
            <dt class="text-muted-foreground">Expires</dt>
            <dd>{memory.expiresAt === null ? 'Never' : formatDate(memory.expiresAt)}</dd>
          </div>
        </dl>
      </div>

      <div class="rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 class="text-caption font-medium uppercase tracking-wide text-muted-foreground">
          Grounding citations ({memory.citations.length})
        </h2>
        {#if memory.citations.length === 0}
          <p class="mt-3 text-body text-muted-foreground">No citations recorded.</p>
        {:else}
          <ul class="mt-3 grid gap-3">
            {#each memory.citations as citation, index (citation.conversationId + index)}
              <li class="rounded-lg border border-border/70 bg-muted/30 p-3">
                {#if citation.excerpt}
                  <p class="flex gap-2 text-body leading-relaxed">
                    <Quote class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span class="line-clamp-3 text-muted-foreground">{citation.excerpt}</span>
                  </p>
                {/if}
                <a
                  href={citationHref(citation)}
                  class="mt-2 inline-flex items-center gap-1 text-caption font-medium text-primary hover:underline"
                >
                  {citation.traceId ? 'View trace' : 'View conversation'}
                  <ExternalLink class="size-3" />
                </a>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </section>
  </div>
</div>

<AlertDialog.Root open={deleteOpen} onOpenChange={(open) => !open && (deleteOpen = false)}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Forget this memory?</AlertDialog.Title>
      <AlertDialog.Description>
        This permanently deletes the memory and its citations. This cannot be undone.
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
