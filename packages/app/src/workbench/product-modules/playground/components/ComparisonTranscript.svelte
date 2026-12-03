<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { toast } from 'svelte-sonner';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Copy from '@lucide/svelte/icons/copy';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Check from '@lucide/svelte/icons/check';
  import X from '@lucide/svelte/icons/x';
  import type { Snippet } from 'svelte';
  import type { PlaygroundMessage } from '@provon/playground/playground';

  let {
    messages,
    streamedOutput = '',
    isRunning = false,
    innerClass = 'flex flex-col gap-4',
    userMessageClass,
    onUpdateMessages,
    onRegenerate,
    emptyState,
  }: {
    messages: readonly PlaygroundMessage[];
    streamedOutput?: string;
    isRunning?: boolean;
    innerClass?: string;
    userMessageClass: string;
    onUpdateMessages: (messages: PlaygroundMessage[]) => void;
    onRegenerate: () => void;
    emptyState?: Snippet;
  } = $props();

  let editingIndex = $state<number | null>(null);
  let editContent = $state('');
  let scrollEl = $state<HTMLDivElement | null>(null);
  let shouldAutoScroll = $state(true);

  // Keep the original array index alongside each visible entry so edit/delete
  // map straight back to the full message list (system messages are hidden but
  // still present at index 0).
  const visibleMessages = $derived(
    messages
      .map((message, index) => ({ message, index }))
      .filter(({ message }) => message.role !== 'system'),
  );

  function isNearBottom(element: HTMLElement): boolean {
    const threshold = 48;
    return element.scrollHeight - element.scrollTop - element.clientHeight < threshold;
  }

  $effect(() => {
    const messagesLength = visibleMessages.length;
    const output = streamedOutput;
    const running = isRunning;
    void tick().then(() => {
      if (!scrollEl || !shouldAutoScroll) return;
      if (messagesLength > 0 || output || running) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    });
  });

  function handleScroll(): void {
    if (!scrollEl) return;
    shouldAutoScroll = isNearBottom(scrollEl);
  }

  function startEdit(index: number): void {
    editingIndex = index;
    editContent = messages[index]?.content ?? '';
  }

  function saveEdit(): void {
    if (editingIndex === null) return;
    const next = [...messages];
    next[editingIndex] = { ...next[editingIndex], content: editContent };
    onUpdateMessages(next);
    editingIndex = null;
  }

  function cancelEdit(): void {
    editingIndex = null;
  }

  function deleteMessage(index: number): void {
    onUpdateMessages(messages.filter((_, i) => i !== index));
  }

  async function copyContent(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content);
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Failed to copy');
    }
  }
</script>

<div bind:this={scrollEl} class="flex-1 overflow-y-auto px-4 py-4" onscroll={handleScroll}>
  <div class={innerClass}>
    {#if visibleMessages.length === 0 && !streamedOutput && !isRunning}
      {@render emptyState?.()}
    {:else}
      {#each visibleMessages as { message, index } (index)}
        {#if message.role === 'user'}
          <div class="flex justify-end">
            {#if editingIndex === index}
              <div class="flex w-[85%] flex-col gap-1.5">
                <Textarea
                  bind:value={editContent}
                  rows={Math.max(2, Math.min(8, editContent.split('\n').length))}
                  class="resize-none text-body"
                  onkeydown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      saveEdit();
                    }
                    if (e.key === 'Escape') cancelEdit();
                  }}
                />
                <div class="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    class="h-7 px-2"
                    aria-label="Cancel edit"
                    onclick={cancelEdit}
                  >
                    <X class="size-3.5" />
                  </Button>
                  <Button size="sm" class="h-7 px-2" aria-label="Save edit" onclick={saveEdit}>
                    <Check class="size-3.5" />
                  </Button>
                </div>
              </div>
            {:else}
              <!--
                `focus-within` matters as much as `group-hover` here: a
                hover-only affordance is unreachable by keyboard, which made
                editing and deleting a message impossible without a mouse.
              -->
              <div class="group flex max-w-[85%] flex-col items-end gap-1">
                <div class={userMessageClass}>{message.content}</div>
                <div
                  class="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    class="size-6 text-muted-foreground"
                    aria-label="Edit message"
                    onclick={() => startEdit(index)}
                  >
                    <Pencil class="size-3" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="size-6 text-muted-foreground hover:text-destructive"
                    aria-label="Delete message"
                    onclick={() => deleteMessage(index)}
                  >
                    <Trash2 class="size-3" />
                  </Button>
                </div>
              </div>
            {/if}
          </div>
        {:else}
          {@const isLastMessage = index === messages.length - 1}
          <div class="group flex flex-col items-start gap-1">
            <div class="max-w-[90%] whitespace-pre-wrap text-body leading-relaxed">
              {message.content}
            </div>
            <div
              class="flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
            >
              <Button
                variant="ghost"
                size="icon"
                class="size-6 text-muted-foreground"
                aria-label="Copy response"
                onclick={() => copyContent(message.content)}
              >
                <Copy class="size-3" />
              </Button>
              {#if isLastMessage}
                <Button
                  variant="ghost"
                  size="icon"
                  class="size-6 text-muted-foreground"
                  aria-label="Regenerate response"
                  title="Regenerate"
                  disabled={isRunning}
                  onclick={onRegenerate}
                >
                  <RefreshCw class="size-3" />
                </Button>
              {/if}
            </div>
          </div>
        {/if}
      {/each}
    {/if}

    {#if isRunning || streamedOutput}
      <div class="flex flex-col items-start gap-1">
        <div class="max-w-[90%] whitespace-pre-wrap text-body leading-relaxed">
          {streamedOutput}<span
            class="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-current align-middle"
          ></span>
        </div>
      </div>
    {/if}
  </div>
</div>
