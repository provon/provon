<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import { cn } from '$lib/utils';
  import { normalizeTags, splitTagTokens } from './tag-input';

  /**
   * Chip editor for free-form term lists. Enter or comma adds a tag, paste
   * splits on commas/newlines, Backspace on an empty field removes the last
   * tag, and each chip can be removed. The value stays a plain string array so
   * callers keep their own wire/draft serialization.
   */
  let {
    value = [],
    onChange,
    placeholder = 'Type and press Enter',
    ariaLabel,
    id,
    disabled = false,
    class: className,
  }: {
    value?: readonly string[];
    onChange?: (next: string[]) => void;
    placeholder?: string;
    ariaLabel: string;
    id?: string;
    disabled?: boolean;
    class?: string;
  } = $props();

  let inputText = $state('');
  let inputEl: HTMLInputElement | undefined;

  function commit(raw?: string): void {
    const candidate = raw ?? inputText;
    const tokens = splitTagTokens(candidate);
    if (tokens.length === 0) {
      inputText = '';
      return;
    }
    onChange?.(normalizeTags([...value, ...tokens]));
    inputText = '';
  }

  function removeAt(index: number): void {
    onChange?.(value.filter((_, entryIndex) => entryIndex !== index));
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (disabled) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Backspace' && inputText === '' && value.length > 0) {
      event.preventDefault();
      removeAt(value.length - 1);
    } else if (event.key === 'Escape') {
      inputText = '';
    }
  }

  function handlePaste(event: ClipboardEvent): void {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (/[,\n\r]/.test(pasted)) {
      event.preventDefault();
      commit(pasted);
    }
  }
</script>

<div
  class={cn(
    'flex min-h-8 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-card px-1.5 py-1 transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
    disabled && 'cursor-not-allowed opacity-50',
    className,
  )}
>
  {#each value as tag, index (tag + index)}
    <span
      class="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-muted py-0 pl-2 pr-1 text-label text-foreground"
    >
      <span class="truncate">{tag}</span>
      <button
        type="button"
        class="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        aria-label={`Remove ${tag}`}
        disabled={disabled}
        onclick={() => removeAt(index)}
      >
        <X class="size-3" />
      </button>
    </span>
  {/each}
  <input
    bind:this={inputEl}
    {id}
    type="text"
    inputmode="text"
    autocomplete="off"
    spellcheck="false"
    aria-label={ariaLabel}
    aria-disabled={disabled}
    disabled={disabled}
    placeholder={value.length === 0 ? placeholder : ''}
    class="h-6 min-w-24 flex-1 basis-24 bg-transparent px-1 text-label text-foreground outline-none placeholder:text-muted-foreground"
    bind:value={inputText}
    onkeydown={handleKeydown}
    onpaste={handlePaste}
    onblur={() => commit()}
  />
</div>
