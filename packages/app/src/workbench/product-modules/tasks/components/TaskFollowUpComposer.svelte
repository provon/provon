<script lang="ts">
  import { onDestroy } from 'svelte';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import ImagePlus from '@lucide/svelte/icons/image-plus';
  import { Button } from '$lib/components/ui/button';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';
  import AgentIcon from './AgentIcon.svelte';
  import TaskComposerImages from './TaskComposerImages.svelte';
  import {
    TASK_IMAGE_ACCEPT,
    TASK_IMAGE_MAX_COUNT,
    TASK_IMAGE_MAX_MB,
    createTaskComposerImages,
  } from './task-composer-images.svelte';

  let {
    value = $bindable(''),
    placeholder,
    busy = false,
    actionLabel = 'Send',
    allowEmpty = false,
    agent = '',
    runnerName = '',
    modelLabel = '',
    onSubmit,
  }: {
    value?: string;
    placeholder: string;
    busy?: boolean;
    actionLabel?: string;
    allowEmpty?: boolean;
    agent?: string;
    runnerName?: string;
    modelLabel?: string;
    onSubmit?: (text: string, images: File[]) => void | Promise<void>;
  } = $props();

  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  let submitting = $state(false);
  const images = createTaskComposerImages();
  const disabled = $derived(busy || submitting);
  const agentLabel = $derived(agent ? desktopAgentDefinition(agent).label : '');
  const contextLabel = $derived(
    [agentLabel, runnerName].filter((part) => part.length > 0).join(' · '),
  );
  const canSubmit = $derived(
    !disabled && (allowEmpty || value.trim().length > 0 || images.images.length > 0),
  );

  onDestroy(() => {
    images.dispose();
  });

  $effect(() => {
    const el = textareaEl;
    void value;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 224)}px`;
  });

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    if (event.altKey || (event.ctrlKey && event.metaKey) || (event.shiftKey && (event.ctrlKey || event.metaKey))) {
      return;
    }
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
    if (disabled) return;
    images.handlePaste(event);
  }

  function openImagePicker(): void {
    if (disabled) return;
    fileInputEl?.click();
  }

  async function submit(): Promise<void> {
    const text = value.trim();
    const files = images.images.map((image) => image.file);
    if ((!text && files.length === 0 && !allowEmpty) || disabled) return;
    submitting = true;
    images.error = null;
    try {
      await onSubmit?.(text, files);
      images.clear();
    } catch (cause) {
      images.error = cause instanceof Error ? cause.message : 'Could not send the message.';
    } finally {
      submitting = false;
    }
  }
</script>

<div
  class="flex w-full flex-col rounded-3xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/35"
  onpaste={handlePaste}
>
  <TaskComposerImages
    images={images.images}
    disabled={disabled}
    onRemove={images.remove}
    class="px-3 pt-3"
  />
  <Textarea
    bind:ref={textareaEl}
    bind:value
    rows={1}
    {placeholder}
    disabled={disabled}
    aria-label={placeholder}
    class="max-h-56 min-h-16 resize-none overflow-y-auto border-0 bg-transparent px-4 pt-3.5 pb-1 text-body leading-body shadow-none placeholder:text-muted-foreground focus-visible:ring-0 disabled:cursor-not-allowed"
    oninput={() => {
      images.error = null;
    }}
    onkeydown={handleKeydown}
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
  <div class="flex min-w-0 items-center justify-between gap-3 px-3 pt-1 pb-2.5">
    <div class="flex min-w-0 items-center gap-1.5 px-1 text-caption text-muted-foreground">
      <button
        type="button"
        class="-ml-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
        aria-label="Attach images"
        title={`Attach images (up to ${TASK_IMAGE_MAX_COUNT}, ${TASK_IMAGE_MAX_MB} MB each)`}
        disabled={disabled || images.images.length >= TASK_IMAGE_MAX_COUNT}
        onclick={openImagePicker}
      >
        <ImagePlus class="size-4" aria-hidden="true" />
      </button>
      {#if agent}
        <AgentIcon {agent} class="size-3.5 shrink-0" />
      {/if}
      {#if contextLabel}
        <span class="min-w-0 truncate" title={contextLabel}>{contextLabel}</span>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-2">
      {#if modelLabel}
        <span class="max-w-44 truncate text-caption text-muted-foreground" title={modelLabel}>
          {modelLabel}
        </span>
      {/if}
      <Button
        size="icon"
        class="rounded-full"
        aria-label={actionLabel}
        title={actionLabel}
        disabled={!canSubmit}
        onclick={() => void submit()}
      >
        {#if busy || submitting}
          <Spinner class="size-4" />
        {:else}
          <ArrowUp class="size-4" />
        {/if}
      </Button>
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
    disabled={disabled}
    onchange={handleFileInput}
  />
</div>
