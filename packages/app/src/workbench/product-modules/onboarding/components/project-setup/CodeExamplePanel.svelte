<script lang="ts">
  import { onDestroy } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { highlightCode, type HighlightLanguage } from './syntax-highlight';

  type LanguageOption = {
    value: string;
    label: string;
    icon: string;
  };

  let {
    languages,
    activeLanguage,
    code,
    language,
    onLanguageChange,
    copyLabel = 'Copy snippet',
    copiedLabel = 'Copied',
    ariaLabel = 'Code example language',
  }: {
    languages: LanguageOption[];
    activeLanguage: string;
    code: string;
    language: HighlightLanguage;
    onLanguageChange: (value: string) => void;
    copyLabel?: string;
    copiedLabel?: string;
    ariaLabel?: string;
  } = $props();

  let copied = $state(false);
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;

  onDestroy(() => {
    if (copyResetTimer) clearTimeout(copyResetTimer);
  });

  async function copyToClipboard(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Copy it manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copied = false;
      }, 1500);
      toast.success('Copied to clipboard.');
    } catch {
      toast.error('Clipboard permission was denied. Copy it manually.');
    }
  }

  function languageButtonClass(isActive: boolean): string {
    return [
      'inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-label font-medium leading-none transition-colors',
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60',
      isActive ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
    ].join(' ');
  }

  const highlighted = $derived(highlightCode(code, language));
</script>

<div class="overflow-hidden rounded-lg border border-border/70 bg-muted/20">
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-2 py-1">
    <div class="flex min-w-0 items-center gap-0.5" aria-label={ariaLabel}>
      {#each languages as option (option.value)}
        <button
          type="button"
          class={languageButtonClass(activeLanguage === option.value)}
          aria-pressed={activeLanguage === option.value}
          onclick={() => onLanguageChange(option.value)}
        >
          <img src={option.icon} alt="" class="size-3.5 shrink-0" />
          {option.label}
        </button>
      {/each}
    </div>
    <Button
      type="button"
      variant="ghost"
      size="sm"
      class="h-7 shrink-0 gap-1.5 rounded-md px-2 text-label font-medium text-muted-foreground hover:bg-muted/40 hover:text-foreground"
      onclick={() => void copyToClipboard()}
    >
      {#if copied}
        <Check class="size-3.5" />
        {copiedLabel}
      {:else}
        <Copy class="size-3.5" />
        {copyLabel}
      {/if}
    </Button>
  </div>
  <pre class="p-3 text-caption leading-5 text-foreground shadow-none"
  ><code class="block"
    >{#each highlighted as line}<span class="block min-h-5"
        >{#each line as token}<span class={token.className}>{token.text}</span>{/each}</span
      >{/each}</code>
  </pre>
</div>

<style>
  /* Examples sit inside narrow cards and popovers that already scroll: wrap
     long commands so they stay readable instead of clipping or scrolling
     inside the snippet. */
  pre code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
