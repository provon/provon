<script lang="ts">
  import { onDestroy } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Copy from '@lucide/svelte/icons/copy';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import JsonCodeBlock from '$lib/components/data-views/JsonCodeBlock.svelte';
  import { prettyJson } from '$lib/utils/format';
  import { toast } from 'svelte-sonner';
  import {
    chatMessagePreview,
    normalizeMessage,
    toolCallContextById,
    type ChatMessage,
  } from './chat-message';
  import TraceMessage from './TraceMessage.svelte';
  import DetailRowCopyButton from './DetailRowCopyButton.svelte';

  let {
    value,
    messages,
    mode,
    toolCallsById: providedToolCallsById = new Map(),
  }: {
    value: unknown;
    messages: unknown[];
    mode: 'formatted' | 'json';
    toolCallsById?: ReadonlyMap<string, { id: string; name: string | null; args: unknown }>;
  } = $props();

  const normalizedMessages = $derived(messages.map((message) => normalizeMessage(message)));
  const localToolCallsById = $derived(toolCallContextById(messages));
  let expandedMessages = $state<Set<number>>(new Set());
  let copiedMessageKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  const allMessagesExpanded = $derived(
    normalizedMessages.length > 0 && expandedMessages.size === normalizedMessages.length,
  );

  function toggleAllMessages(): void {
    expandedMessages = allMessagesExpanded
      ? new Set()
      : new Set(normalizedMessages.map((_, index) => index));
  }

  function toggleMessage(index: number): void {
    const next = new Set(expandedMessages);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    expandedMessages = next;
  }

  function toolCallContext(message: ChatMessage) {
    const response = message.parts.find((part) => part.kind === 'tool_call_response');
    return response?.kind === 'tool_call_response' && response.id
      ? (providedToolCallsById.get(response.id) ?? localToolCallsById.get(response.id) ?? null)
      : null;
  }

  function roleLabel(message: ChatMessage): string {
    return message.role || 'unknown';
  }

  function messagePreview(message: ChatMessage): string {
    return chatMessagePreview(message, toolCallContext(message));
  }

  async function copyMessage(key: string, message: unknown): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the message and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(prettyJson(message));
      copiedMessageKey = key;
      if (copiedTimer !== null) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copiedMessageKey = null;
        copiedTimer = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the message and copy it manually.');
    }
  }

  onDestroy(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer);
  });
</script>

<div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
  <div class="flex h-9 items-center justify-between gap-2 border-b border-border/50 bg-muted/40 pl-3 pr-1.5">
    <div class="flex min-w-0 items-center gap-1.5">
      <MessageSquare class="size-3 text-muted-foreground" />
      <h5 class="m-0 text-caption font-semibold text-foreground">Messages</h5>
      <Badge variant="outline" class="h-4 min-w-4 px-1.5 normal-case tracking-normal">
        {normalizedMessages.length}
      </Badge>
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon-xs"
        class="text-muted-foreground hover:text-foreground"
        title={copiedMessageKey === 'all' ? 'Copied' : 'Copy all messages'}
        aria-label={copiedMessageKey === 'all' ? 'Messages copied' : 'Copy all messages'}
        onclick={() => copyMessage('all', value)}
      >
        {#if copiedMessageKey === 'all'}
          <Check class="size-3 text-success" />
        {:else}
          <Copy class="size-3" />
        {/if}
      </Button>
      {#if mode === 'formatted' && normalizedMessages.length > 0}
        <Button
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          title={allMessagesExpanded ? 'Collapse all messages' : 'Expand all messages'}
          aria-label={allMessagesExpanded ? 'Collapse all messages' : 'Expand all messages'}
          aria-pressed={allMessagesExpanded}
          onclick={toggleAllMessages}
        >
          {#if allMessagesExpanded}
            <ChevronsDownUp class="size-3" />
          {:else}
            <ChevronsUpDown class="size-3" />
          {/if}
        </Button>
      {/if}
    </div>
  </div>

  {#if mode === 'json'}
    <JsonCodeBlock
      {value}
      maxHeight="none"
      class="rounded-none border-0 bg-transparent shadow-none"
      preClass="p-3 text-caption"
    />
  {:else}
    <div>
      {#each normalizedMessages as message, messageIndex (messageIndex)}
        {@const messageKey = `message-${messageIndex}`}
        {@const isExpanded = expandedMessages.has(messageIndex)}
        {@const context = toolCallContext(message)}
        <div class="border-b border-border/50 last:border-b-0">
          <div class="detail-copy-row flex min-h-9 min-w-0 items-center transition-colors hover:bg-muted/40">
            <button
              type="button"
              class="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
              aria-expanded={isExpanded}
              aria-controls={`${messageKey}-content`}
              onclick={() => toggleMessage(messageIndex)}
            >
              <span class="shrink-0 text-caption font-semibold capitalize text-foreground">
                {roleLabel(message)}
              </span>
              {#if message.name}
                <code class="shrink-0 text-caption text-muted-foreground">{message.name}</code>
              {/if}
              <span class="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                {messagePreview(message)}
              </span>
            </button>
            <div class="flex shrink-0 items-center pr-1.5">
              <DetailRowCopyButton
                copied={copiedMessageKey === messageKey}
                label={`Copy ${roleLabel(message)} message`}
                onclick={() => copyMessage(messageKey, message.raw)}
              />
              <Button
                variant="ghost"
                size="icon-xs"
                class="text-muted-foreground hover:bg-transparent hover:text-foreground"
                title={isExpanded ? `Collapse ${roleLabel(message)} message` : `Expand ${roleLabel(message)} message`}
                aria-label={isExpanded ? `Collapse ${roleLabel(message)} message` : `Expand ${roleLabel(message)} message`}
                aria-expanded={isExpanded}
                aria-controls={`${messageKey}-content`}
                onclick={() => toggleMessage(messageIndex)}
              >
                <ChevronDown class="size-3 transition-transform {isExpanded ? 'rotate-180' : ''}" />
              </Button>
            </div>
          </div>
          {#if isExpanded}
            <div
              id={`${messageKey}-content`}
              class="max-h-80 overflow-y-auto overscroll-contain border-t border-border/40 bg-muted/40 px-3 py-3"
            >
              <TraceMessage message={message.raw} showIdentity={false} compact toolCallContext={context} />
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
