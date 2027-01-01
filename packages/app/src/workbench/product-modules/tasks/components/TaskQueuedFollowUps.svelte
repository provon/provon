<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil';
  import Play from '@lucide/svelte/icons/play';
  import X from '@lucide/svelte/icons/x';
  import type { AgentTaskQueuedFollowUp, TaskRunnerView } from '@provon/tasks/tasks';
  import { Button } from '$lib/components/ui/button';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';

  let {
    items,
    runners = [],
    disabled = false,
    canRunNow = false,
    onUpdate,
    onRemove,
    onRunNow,
  }: {
    items: readonly AgentTaskQueuedFollowUp[];
    runners?: readonly TaskRunnerView[];
    disabled?: boolean;
    canRunNow?: boolean;
    onUpdate: (followUpId: string, text: string) => Promise<void>;
    onRemove: (followUpId: string) => Promise<void>;
    onRunNow: (followUpId: string) => Promise<void>;
  } = $props();

  let editingId = $state<string | null>(null);
  let editDraft = $state('');
  let busyId = $state<string | null>(null);
  let error = $state<string | null>(null);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);

  $effect(() => {
    if (editingId && textareaEl) textareaEl.focus();
  });

  function startEdit(item: AgentTaskQueuedFollowUp): void {
    editingId = item.id;
    editDraft = item.body;
    error = null;
  }

  function cancelEdit(): void {
    editingId = null;
    editDraft = '';
  }

  async function save(item: AgentTaskQueuedFollowUp): Promise<void> {
    const text = editDraft.trim();
    if (!text || busyId) return;
    busyId = item.id;
    error = null;
    try {
      await onUpdate(item.id, text);
      editingId = null;
      editDraft = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not update this follow-up.';
    } finally {
      busyId = null;
    }
  }

  async function remove(item: AgentTaskQueuedFollowUp): Promise<void> {
    if (busyId) return;
    busyId = item.id;
    error = null;
    try {
      await onRemove(item.id);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not remove this follow-up.';
    } finally {
      busyId = null;
    }
  }

  async function runNow(item: AgentTaskQueuedFollowUp): Promise<void> {
    if (busyId) return;
    busyId = item.id;
    error = null;
    try {
      await onRunNow(item.id);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not run this follow-up now.';
    } finally {
      busyId = null;
    }
  }
</script>

<section class="flex flex-col gap-2 rounded-xl border border-border-subtle bg-muted/40 px-3 py-2.5" aria-label="Queued follow-ups">
  <div class="flex items-center justify-between gap-2">
    <span class="text-caption font-medium text-muted-foreground">
      Queued follow-ups · {items.length}
    </span>
    <span class="text-caption text-muted-foreground">
      {canRunNow ? 'Runs when you start it' : 'Runs after the current run finishes'}
    </span>
  </div>
  {#if error}
    <p class="m-0 text-caption text-destructive" role="alert">{error}</p>
  {/if}
  <ul class="m-0 flex list-none flex-col gap-1.5 p-0">
    {#each items as item (item.id)}
      {@const target = runners.find((runner) => runner.id === item.selection?.runner_id)}
      <li class="flex items-start gap-2 rounded-lg bg-card px-2.5 py-2">
        {#if editingId === item.id}
          <div class="flex min-w-0 flex-1 flex-col gap-2">
            <Textarea
              bind:ref={textareaEl}
              bind:value={editDraft}
              rows={2}
              aria-label="Edit queued follow-up"
              class="min-h-14 text-label"
              disabled={busyId === item.id}
            />
            <div class="flex justify-end gap-1.5">
              <Button variant="ghost" size="xs" onclick={cancelEdit} disabled={busyId === item.id}>
                Cancel
              </Button>
              <Button
                size="xs"
                onclick={() => void save(item)}
                disabled={!editDraft.trim() || busyId === item.id}
              >
                {#if busyId === item.id}<Spinner class="size-3" />{/if}
                Save
              </Button>
            </div>
          </div>
        {:else}
          <p class="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words text-label leading-5 text-foreground [overflow-wrap:anywhere]">
            {#if item.body}
              {item.body}
            {:else}
              <span class="text-muted-foreground">Image follow-up</span>
            {/if}
            {#if item.attachments.length > 0}
              <span class="ml-1 text-caption text-muted-foreground">
                +{item.attachments.length} {item.attachments.length === 1 ? 'image' : 'images'}
              </span>
            {/if}
            {#if target}
              <span class="ml-1 text-caption text-muted-foreground">
                · {desktopAgentDefinition(target.agent).label}
              </span>
            {/if}
          </p>
          <div class="flex shrink-0 items-center gap-0.5">
            {#if canRunNow}
              <Button
                variant="ghost"
                size="xs"
                class="gap-1 px-1.5 text-muted-foreground hover:text-foreground"
                aria-label="Run this follow-up now"
                title="Run this follow-up now"
                disabled={disabled || busyId !== null}
                onclick={() => void runNow(item)}
              >
                {#if busyId === item.id}
                  <Spinner class="size-3" />
                {:else}
                  <Play class="size-3" aria-hidden="true" />
                {/if}
                Run now
              </Button>
            {/if}
            <Button
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-foreground"
              aria-label="Edit queued follow-up"
              title="Edit queued follow-up"
              disabled={disabled || busyId !== null}
              onclick={() => startEdit(item)}
            >
              <Pencil class="size-3" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              class="text-muted-foreground hover:text-destructive"
              aria-label="Remove queued follow-up"
              title="Remove queued follow-up"
              disabled={disabled || busyId !== null}
              onclick={() => void remove(item)}
            >
              <X class="size-3" aria-hidden="true" />
            </Button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
</section>
