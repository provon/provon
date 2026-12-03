<script lang="ts">
  import User from '@lucide/svelte/icons/user';
  import Bot from '@lucide/svelte/icons/bot';
  import Wrench from '@lucide/svelte/icons/wrench';
  import Info from '@lucide/svelte/icons/info';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import Brain from '@lucide/svelte/icons/brain';
  import FileCode from '@lucide/svelte/icons/file-code';
  import Image from '@lucide/svelte/icons/image';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { Button } from '$lib/components/ui/button';
  import { Badge } from '$lib/components/ui/badge';
  import * as Collapsible from '$lib/components/ui/collapsible';
  import { prettyJson } from '$lib/utils/format';
  import {
    normalizeMessage,
    type ChatPart,
    type ChatRole,
  } from './chat-message';

  let {
    message,
    showIdentity = true,
    compact = false,
    toolCallContext = null,
  } = $props<{
    message: any;
    showIdentity?: boolean;
    compact?: boolean;
    toolCallContext?: { id: string; name: string | null; args: unknown } | null;
  }>();

  const normalized = $derived(normalizeMessage(message));
  const role = $derived(normalized.role.toLowerCase());

  const isUser = $derived(role === 'user');
  const isAssistant = $derived(role === 'assistant' || role === 'model');
  const isTool = $derived(role === 'tool' || role === 'function');
  const isSystem = $derived(role === 'system');

  function imageAltLabel(part: { fileId?: string; mimeType?: string }): string {
    return part.fileId ?? part.mimeType ?? 'inline image';
  }

  function imageReferenceLabel(part: Extract<ChatPart, { kind: 'image' }>): string {
    return part.label ?? 'Image reference';
  }

  function roleLabel(value: ChatRole): string {
    return value || 'unknown';
  }
</script>

<div
  data-trace-message
  class={showIdentity
    ? 'flex gap-3 border-b border-border/50 py-3 last:border-0'
    : 'flex min-h-0 min-w-0 flex-1 flex-col'}
>
  {#if showIdentity}
    <div class="mt-0.5 shrink-0">
      {#if isUser}
        <div class="flex size-6 items-center justify-center rounded-full bg-primary/10 text-primary">
          <User class="size-3.5" />
        </div>
      {:else if isAssistant}
        <div class="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Bot class="size-3.5" />
        </div>
      {:else if isTool}
        <div class="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Wrench class="size-3.5" />
        </div>
      {:else if isSystem}
        <div class="flex size-6 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Sparkles class="size-3.5" />
        </div>
      {:else}
        <div class="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Info class="size-3.5" />
        </div>
      {/if}
    </div>
  {/if}
  <div class="flex-1 min-w-0 min-h-0 space-y-2 {showIdentity ? '' : 'flex flex-col'}">
    {#if showIdentity}
      <div class="flex items-center gap-2">
        <span class="text-label font-semibold capitalize text-foreground">{roleLabel(normalized.role)}</span>
        {#if normalized.name}
          <span class="text-label font-mono text-muted-foreground bg-muted px-1.5 rounded-sm">{normalized.name}</span>
        {/if}
        {#if normalized.finishReason}
          <span class="text-label font-mono text-muted-foreground">finish: {normalized.finishReason}</span>
        {/if}
      </div>
    {/if}

    {#if normalized.parts.length === 0}
      <pre class="{compact ? 'text-caption' : 'text-label'} text-muted-foreground m-0 bg-muted/30 p-2 rounded whitespace-pre-wrap break-words">{prettyJson(normalized.raw)}</pre>
    {:else}
      <div
        data-trace-message-content
        class="space-y-2 {showIdentity ? '' : 'min-w-0 flex-1'}"
      >
        {#each normalized.parts as part}
          {#if part.kind === 'text'}
            <div class="{compact ? 'text-label' : 'text-subhead'} text-foreground whitespace-pre-wrap leading-relaxed">{part.content}</div>
          {:else if part.kind === 'reasoning'}
            <Collapsible.Root>
              <Collapsible.Trigger>
                {#snippet child({ props })}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="-ml-1.5 h-6 gap-1 px-1.5 text-caption text-muted-foreground"
                    {...props}
                  >
                    <Brain class="size-3" />
                    Reasoning
                    <ChevronDown class="size-3" />
                  </Button>
                {/snippet}
              </Collapsible.Trigger>
              <Collapsible.Content>
                <div class="mt-1 rounded-md bg-muted/30 p-2">
                  <p class="whitespace-pre-wrap text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {part.content}
                  </p>
                </div>
              </Collapsible.Content>
            </Collapsible.Root>
          {:else if part.kind === 'image'}
            {#if part.src}
              <img
                src={part.src}
                alt={imageAltLabel(part)}
                class="max-h-72 w-auto max-w-full rounded-md bg-muted/30 object-contain"
              />
            {:else}
              <div class="flex items-center gap-2 rounded-md bg-muted/30 px-2 py-1.5 text-label text-muted-foreground">
                <Image class="size-3.5" />
                <span>{imageReferenceLabel(part)}</span>
                {#if part.fileId}
                  <span class="font-mono">{part.fileId}</span>
                {/if}
                {#if part.mimeType}
                  <Badge variant="outline" class="normal-case tracking-normal">{part.mimeType}</Badge>
                {/if}
              </div>
            {/if}
          {:else if part.kind === 'media'}
            <div class="flex items-center gap-2 rounded-md bg-muted/30 px-2 py-1.5 text-label text-muted-foreground">
              <FileCode class="size-3.5" />
              <span class="font-mono">
                {part.modality ?? part.mimeType ?? 'media'}
              </span>
              {#if part.src}
                <span class="truncate font-mono">{part.src}</span>
              {:else if part.fileId}
                <span class="font-mono">{part.fileId}</span>
              {/if}
            </div>
          {:else if part.kind === 'tool_call'}
            <div class="rounded-md bg-muted/40 p-2.5">
              <div class="flex items-center gap-2 mb-1.5">
                <Wrench class="size-3 text-muted-foreground" />
                <span class="text-label font-mono font-medium">{part.name ?? 'tool_call'}</span>
                {#if part.id}
                  <span class="text-caption font-mono text-muted-foreground">{part.id}</span>
                {/if}
              </div>
              <pre class="text-label text-muted-foreground m-0 overflow-x-auto rounded bg-muted/30 p-2">{prettyJson(part.args)}</pre>
            </div>
          {:else if part.kind === 'tool_call_response'}
            <div class="rounded-md bg-muted/40 p-2.5">
              <div class="flex items-center gap-2 mb-1.5">
                <Wrench class="size-3 text-muted-foreground" />
                <span class="text-label font-mono font-medium">{toolCallContext?.name ?? 'Tool result'}</span>
                {#if part.id}
                  <span class="text-caption font-mono text-muted-foreground">{part.id}</span>
                {/if}
              </div>
              {#if toolCallContext}
                <div class="mb-2">
                  <div class="mb-1 text-caption font-medium text-muted-foreground">Arguments</div>
                  <pre class="text-label text-muted-foreground m-0 overflow-x-auto rounded bg-muted/30 p-2">{prettyJson(toolCallContext.args)}</pre>
                </div>
                <div class="mb-1 text-caption font-medium text-muted-foreground">Result</div>
              {/if}
              {#if typeof part.result === 'string'}
                <p class="text-label text-muted-foreground m-0 whitespace-pre-wrap break-words">{part.result}</p>
              {:else}
                <pre class="text-label text-muted-foreground m-0 overflow-x-auto rounded bg-muted/30 p-2">{prettyJson(part.result)}</pre>
              {/if}
            </div>
          {:else}
            <pre class="text-label text-muted-foreground m-0 bg-muted/30 p-2 rounded whitespace-pre-wrap break-words">{prettyJson(part.raw)}</pre>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</div>
