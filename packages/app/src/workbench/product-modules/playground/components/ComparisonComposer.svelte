<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { Kbd } from '$lib/components/ui/kbd';
  import Send from '@lucide/svelte/icons/send';
  import Loader2 from '@lucide/svelte/icons/loader-2';
  import Play from '@lucide/svelte/icons/play';

  interface Props {
    disabled?: boolean;
    runCount?: number;
    onSend: (content: string) => Promise<void>;
  }

  let { disabled = false, runCount = 0, onSend }: Props = $props();

  let content = $state('');
  let sending = $state(false);
  let textareaEl = $state<HTMLTextAreaElement | null>(null);

  const placeholder = $derived(
    disabled
      ? 'Add a model to start comparing...'
      : runCount <= 1
        ? 'Send a message...'
        : `Send to all ${runCount} models...`,
  );

  /**
   * Grow with the message up to a ceiling.
   *
   * The composer was a fixed single row, so a prompt of any real length was
   * edited through a one-line slit — the exact input a comparison canvas is
   * built around. The cap keeps the transcript from being squeezed off-screen.
   */
  function autoResize(): void {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = `${Math.min(textareaEl.scrollHeight, 200)}px`;
  }

  async function handleSend(): Promise<void> {
    if (disabled || !content.trim() || sending) return;
    const text = content.trim();
    content = '';
    if (textareaEl) textareaEl.style.height = 'auto';
    sending = true;
    try {
      await onSend(text);
    } finally {
      sending = false;
    }
  }
</script>

<!--
  A floating, centred composer in the ChatGPT / Claude mould: capped width so
  it never stretches edge-to-edge on wide comparison canvases, a large radius
  and soft elevation so it reads as a detached input panel rather than
  another bordered panel, and a circular send action anchored to its trailing
  edge. The keystroke hint sits beneath it, also centred.
-->
<div class="flex shrink-0 flex-col items-center gap-1.5 pt-1.5">
  <div
    class="flex w-full max-w-3xl items-end gap-2 rounded-3xl border border-border bg-card p-2 shadow-none transition-shadow focus-within:border-primary/35 focus-within:shadow-lg hover:shadow-lg"
  >
    <Textarea
      bind:ref={textareaEl}
      bind:value={content}
      rows={1}
      class="max-h-50 min-h-8 flex-1 resize-none self-center border-0 bg-transparent px-2.5 py-1.5 text-body leading-relaxed shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
      {placeholder}
      disabled={disabled || sending}
      oninput={autoResize}
      onkeydown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          void handleSend();
        }
      }}
    />

    <Button
      size="icon-lg"
      class="size-9 shrink-0 self-end rounded-full"
      aria-label={runCount > 1 ? `Send to all ${runCount} models` : 'Send message'}
      disabled={disabled || !content.trim() || sending}
      onclick={() => void handleSend()}
    >
      {#if sending}
        <Loader2 class="size-4 animate-spin" strokeWidth={1.8} />
      {:else if runCount > 1}
        <Play class="size-4 fill-current" strokeWidth={1.8} />
      {:else}
        <Send class="size-4" strokeWidth={1.8} />
      {/if}
    </Button>
  </div>

  {#if !disabled && runCount > 0}
    <div class="flex items-center gap-1 text-micro text-muted-foreground">
      <Kbd class="h-4 px-1 text-micro">Enter</Kbd>
      <span>to send</span>
      <span class="mx-0.5">·</span>
      <Kbd class="h-4 px-1 text-micro">Shift</Kbd>
      <span>+</span>
      <Kbd class="h-4 px-1 text-micro">Enter</Kbd>
      <span>for new line</span>
      {#if runCount > 1}
        <span class="mx-0.5">·</span>
        <span>runs all {runCount} models</span>
      {/if}
    </div>
  {/if}
</div>
