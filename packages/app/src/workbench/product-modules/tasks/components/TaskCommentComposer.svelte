<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import AtSign from '@lucide/svelte/icons/at-sign';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import ImagePlus from '@lucide/svelte/icons/image-plus';
  import type { ProjectMember } from '@provon/api/workbench/api-types';
  import { Button } from '$lib/components/ui/button';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import { cn, identityTileClass } from '$lib/utils';
  import TaskComposerImages from './TaskComposerImages.svelte';
  import {
    TASK_IMAGE_ACCEPT,
    TASK_IMAGE_MAX_COUNT,
    TASK_IMAGE_MAX_MB,
    createTaskComposerImages,
  } from './task-composer-images.svelte';
  import {
    activeMentionQuery,
    applyMention,
    filterMentionCandidates,
    insertMentionTrigger,
    mentionCandidatesFrom,
    type TaskMentionCandidate,
    type TaskMentionMatch,
  } from './task-thread';

  let {
    members = [],
    initialText = '',
    submitLabel = 'Send',
    replyToLabel = null,
    onSubmit,
    onCancel,
    onCancelReply,
  }: {
    members?: readonly ProjectMember[];
    initialText?: string;
    submitLabel?: string;
    replyToLabel?: string | null;
    onSubmit: (body: string, images: File[]) => void | Promise<void>;
    onCancel: () => void;
    onCancelReply?: () => void;
  } = $props();

  let draft = $state(untrack(() => initialText));
  const images = createTaskComposerImages();
  let submitting = $state(false);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let mentionListEl = $state<HTMLDivElement | null>(null);
  let mentionMatch = $state<TaskMentionMatch | null>(null);
  let mentionDismissed = $state(false);
  let mentionIndex = $state(0);

  const candidates = $derived(mentionCandidatesFrom(members));
  const mentionOpen = $derived(mentionMatch !== null && !mentionDismissed);
  const filteredCandidates = $derived(
    mentionOpen && mentionMatch ? filterMentionCandidates(candidates, mentionMatch.query) : [],
  );
  const canSubmit = $derived(
    !submitting && (draft.trim().length > 0 || images.images.length > 0),
  );

  onDestroy(() => {
    images.dispose();
  });

  $effect(() => {
    const el = textareaEl;
    void draft;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  });

  $effect(() => {
    const el = mentionListEl;
    const index = mentionIndex;
    const query = mentionMatch?.query;
    if (!el || !mentionOpen) return;
    void query;
    el.querySelector<HTMLElement>(`[data-mention-index="${index}"]`)?.scrollIntoView({
      block: 'nearest',
    });
  });

  onMount(() => {
    const el = textareaEl;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });

  function syncMention(el: HTMLTextAreaElement): void {
    const next = activeMentionQuery(el.value, el.selectionStart ?? el.value.length);
    if (!next) {
      mentionMatch = null;
      mentionDismissed = false;
      mentionIndex = 0;
      return;
    }
    if (next.start !== mentionMatch?.start || next.query !== mentionMatch?.query) {
      mentionDismissed = false;
      mentionIndex = 0;
    }
    mentionMatch = next;
  }

  function syncMentionFromEvent(event: Event): void {
    if (event.currentTarget instanceof HTMLTextAreaElement) {
      syncMention(event.currentTarget);
    }
  }

  function dismissMention(): void {
    mentionDismissed = true;
    mentionIndex = 0;
  }

  async function selectMention(candidate: TaskMentionCandidate): Promise<void> {
    if (!mentionMatch) return;
    const el = textareaEl;
    const current = el?.value ?? draft;
    const applied = applyMention(current, mentionMatch, candidate.label);
    draft = applied.text;
    mentionMatch = null;
    mentionDismissed = false;
    mentionIndex = 0;
    images.error = null;
    await tick();
    el?.focus();
    el?.setSelectionRange(applied.caret, applied.caret);
  }

  async function startMention(): Promise<void> {
    if (submitting) return;
    const el = textareaEl;
    if (!el) return;
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? start;
    const applied = insertMentionTrigger(draft, start, end);
    draft = applied.text;
    mentionDismissed = false;
    mentionIndex = 0;
    images.error = null;
    await tick();
    el.focus();
    el.setSelectionRange(applied.caret, applied.caret);
    syncMention(el);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.isComposing || (event as KeyboardEvent & { keyCode?: number }).keyCode === 229) {
      return;
    }
    if (mentionOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissMention();
        return;
      }
      if (filteredCandidates.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          mentionIndex = (mentionIndex + 1) % filteredCandidates.length;
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          mentionIndex =
            (mentionIndex - 1 + filteredCandidates.length) % filteredCandidates.length;
          return;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault();
          const candidate = filteredCandidates[mentionIndex] ?? filteredCandidates[0];
          if (candidate) void selectMention(candidate);
          return;
        }
      }
    }
    if (event.key === 'Escape' && draft.trim().length === 0 && images.images.length === 0) {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!event.repeat) void submit();
    }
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
    const text = draft.trim();
    const files = images.images.map((image) => image.file);
    if ((!text && files.length === 0) || submitting) return;
    submitting = true;
    images.error = null;
    try {
      await onSubmit(text, files);
      images.clear();
    } catch (cause) {
      images.error = cause instanceof Error ? cause.message : 'Could not add the comment.';
    } finally {
      submitting = false;
    }
  }
</script>

<div class="relative flex flex-col gap-2" onpaste={handlePaste}>
  <div
    class="overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/35"
  >
    {#if replyToLabel}
      <div
        class="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-1.5 text-caption text-muted-foreground"
      >
        <span class="min-w-0 truncate">Replying to {replyToLabel}</span>
        {#if onCancelReply}
          <button
            type="button"
            class="shrink-0 rounded px-1.5 py-0.5 text-caption text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            onclick={onCancelReply}
          >
            Cancel reply
          </button>
        {/if}
      </div>
    {/if}
    <TaskComposerImages
      images={images.images}
      disabled={submitting}
      onRemove={images.remove}
      class="border-b border-border-subtle p-2.5"
    />

    <div class="relative">
      <Textarea
        bind:ref={textareaEl}
        bind:value={draft}
        rows={2}
        aria-label={replyToLabel ? `Reply to ${replyToLabel}` : 'Add a comment'}
        placeholder={replyToLabel ? 'Write a reply…' : 'Add a comment… @ to mention'}
        class="max-h-40 min-h-16 resize-none overflow-y-auto border-0 bg-transparent py-2.5 pl-3 pr-16 text-body leading-body shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
        oninput={(event) => {
          images.error = null;
          syncMentionFromEvent(event);
        }}
        onclick={(event) => syncMentionFromEvent(event)}
        onkeyup={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
            syncMentionFromEvent(event);
          }
        }}
        onkeydown={handleKeydown}
      />

      <div class="absolute right-1.5 top-1.5 flex items-center gap-0.5">
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          aria-label="Mention a teammate"
          title="Mention a teammate"
          disabled={submitting}
          onclick={() => void startMention()}
        >
          <AtSign class="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          aria-label="Attach images"
          title={`Attach images (up to ${TASK_IMAGE_MAX_COUNT}, ${TASK_IMAGE_MAX_MB} MB each)`}
          disabled={submitting || images.images.length >= TASK_IMAGE_MAX_COUNT}
          onclick={openImagePicker}
        >
          <ImagePlus class="size-3.5" aria-hidden="true" />
        </button>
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

    {#if images.error}
      <p
        class="m-0 flex items-start gap-1.5 border-t border-border-subtle px-3 py-2 text-caption text-destructive-muted-foreground"
        role="alert"
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 break-words [overflow-wrap:anywhere]">{images.error}</span>
      </p>
    {/if}
  </div>

  {#if mentionOpen}
    <div
      bind:this={mentionListEl}
      class="absolute right-0 bottom-full z-50 mb-2 max-h-[min(20rem,60vh)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-overlay"
      role="listbox"
      aria-label="Mention a teammate"
    >
      {#if filteredCandidates.length === 0}
        <p class="m-0 px-2.5 py-3 text-caption text-muted-foreground">
          {candidates.length === 0
            ? 'No teammates available to mention.'
            : 'No matching teammates.'}
        </p>
      {:else}
        {#each filteredCandidates as candidate, index (candidate.id)}
          <button
            type="button"
            role="option"
            data-mention-index={index}
            aria-selected={index === mentionIndex}
            class={cn(
              'flex w-full min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none',
              index === mentionIndex ? 'bg-muted' : 'hover:bg-foreground/[0.04]',
            )}
            onmousedown={(event) => event.preventDefault()}
            onmouseenter={() => (mentionIndex = index)}
            onclick={() => void selectMention(candidate)}
          >
            <span
              class={cn(
                'flex size-10 shrink-0 items-center justify-center rounded-full text-label font-medium',
                identityTileClass(candidate.id),
              )}
              aria-hidden="true"
            >
              {candidate.initials}
            </span>
            <span class="min-w-0 flex-1">
              <span
                class={cn(
                  'block truncate text-body font-medium',
                  index === mentionIndex ? 'text-info' : 'text-foreground',
                )}
              >
                {candidate.label}
              </span>
              <span class="block truncate text-caption text-muted-foreground">
                {candidate.email}
              </span>
            </span>
          </button>
        {/each}
      {/if}
    </div>
  {/if}

  <div class="flex items-center justify-end gap-1.5">
    <Button
      variant="outline"
      size="sm"
      class="h-8 px-3 text-caption"
      disabled={submitting}
      onclick={onCancel}
    >
      Cancel
    </Button>
    <Button
      size="sm"
      class="h-8 px-3 text-caption"
      title={`${submitLabel} (⌘/Ctrl + Enter)`}
      disabled={!canSubmit}
      onclick={() => void submit()}
    >
      {#if submitting}
        <Spinner class="size-3.5" />
      {/if}
      {submitLabel}
    </Button>
  </div>
</div>
