<script lang="ts">
  import { onDestroy, tick, type Snippet } from 'svelte';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import ImagePlus from '@lucide/svelte/icons/image-plus';
  import { Button } from '$lib/components/ui/button';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { cn } from '$lib/utils';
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
    submitting = $bindable(false),
    actionLabel = 'Send',
    allowEmpty = false,
    submitEnabled = true,
    autoFocus = false,
    focusNonce = 0,
    submitTooltip,
    class: className = '',
    top,
    leading,
    actions,
    onSubmit,
  }: {
    value?: string;
    placeholder: string;
    busy?: boolean;
    submitting?: boolean;
    actionLabel?: string;
    allowEmpty?: boolean;
    submitEnabled?: boolean;
    autoFocus?: boolean;
    focusNonce?: number;
    submitTooltip?: string;
    class?: string;
    top?: Snippet;
    leading?: Snippet;
    actions?: Snippet;
    onSubmit: (
      text: string,
      images: readonly File[],
      options: { stay: boolean },
    ) => void | Promise<void>;
  } = $props();

  let textareaEl = $state<HTMLTextAreaElement | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);
  const images = createTaskComposerImages();
  const disabled = $derived(busy || submitting);
  const canSubmit = $derived(
    !disabled &&
      submitEnabled &&
      (allowEmpty || value.trim().length > 0 || images.images.length > 0),
  );

  onDestroy(() => {
    images.dispose();
  });

  $effect(() => {
    const el = textareaEl;
    void value;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  });

  $effect(() => {
    if (!autoFocus || !textareaEl) return;
    textareaEl.focus();
  });

  $effect(() => {
    if (focusNonce <= 0 || !textareaEl) return;
    textareaEl.focus();
  });

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    if (
      event.altKey ||
      (event.ctrlKey && event.metaKey) ||
      (event.shiftKey && (event.ctrlKey || event.metaKey))
    ) {
      return;
    }
    if (event.shiftKey) return;
    const legacyKeyCode = (event as KeyboardEvent & { keyCode?: number }).keyCode;
    if (event.isComposing || legacyKeyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    void submit({ stay: event.metaKey || event.ctrlKey });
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

  async function submit(options: { stay: boolean }): Promise<void> {
    const text = value.trim();
    const files = images.images.map((image) => image.file);
    if (!canSubmit) return;
    submitting = true;
    images.error = null;
    try {
      await onSubmit(text, files, options);
      value = '';
      images.clear();
      if (options.stay) {
        await tick();
        textareaEl?.focus();
      }
    } catch (cause) {
      images.error = cause instanceof Error ? cause.message : 'Could not send the message.';
    } finally {
      submitting = false;
    }
  }
</script>

<div
  class={cn(
    'relative z-10 flex min-w-0 flex-col rounded-3xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/35',
    className,
  )}
  onpaste={handlePaste}
>
  {#if top}
    {@render top()}
  {/if}
  <TaskComposerImages
    images={images.images}
    disabled={disabled}
    onRemove={images.remove}
    class="px-3 pt-2.5"
  />
  <Textarea
    bind:ref={textareaEl}
    bind:value
    rows={1}
    {placeholder}
    aria-label={placeholder}
    disabled={disabled}
    class="max-h-72 min-h-20 resize-none overflow-y-auto border-0 bg-transparent px-4 pb-1 pt-3.5 text-body leading-5 shadow-none placeholder:text-muted-foreground focus-visible:ring-0 disabled:cursor-wait"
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

  <div class="flex min-w-0 items-center justify-between gap-2 px-3 pb-2.5 pt-1">
    <div class="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        class="-ml-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
        aria-label="Attach images"
        title={`Attach images (up to ${TASK_IMAGE_MAX_COUNT}, ${TASK_IMAGE_MAX_MB} MB each)`}
        disabled={disabled || images.images.length >= TASK_IMAGE_MAX_COUNT}
        onclick={openImagePicker}
      >
        <ImagePlus class="size-4" aria-hidden="true" />
      </button>
      {#if leading}
        <div class="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          {@render leading()}
        </div>
      {/if}
    </div>
    <div class="flex min-w-0 flex-1 items-center justify-end gap-1.5">
      {#if actions}
        {@render actions()}
      {/if}
      <Tooltip.Provider delayDuration={300}>
        <Tooltip.Root>
          <Tooltip.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                size="sm"
                class="h-8 min-w-28 shrink-0 gap-1.5 rounded-full px-3"
                aria-label={actionLabel}
                aria-busy={disabled}
                disabled={!canSubmit}
                onclick={() => void submit({ stay: false })}
              >
                {#if disabled}
                  <Spinner class="size-3.5" />
                {:else}
                  <ArrowUp class="size-3.5" />
                {/if}
                <span>{actionLabel}</span>
              </Button>
            {/snippet}
          </Tooltip.Trigger>
          <Tooltip.Content side="top" sideOffset={6} class="text-caption">
            {submitTooltip ?? actionLabel}
          </Tooltip.Content>
        </Tooltip.Root>
      </Tooltip.Provider>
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
