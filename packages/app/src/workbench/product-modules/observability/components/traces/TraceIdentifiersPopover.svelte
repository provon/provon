<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import Link2 from '@lucide/svelte/icons/link-2';
  import { toast } from 'svelte-sonner';

  interface IdentifierItem {
    key: 'trace' | 'conversation' | 'span' | 'user';
    label: string;
    value: string | null;
    href: string | null;
  }

  let {
    traceId = null,
    conversationId = null,
    spanId = null,
    userId = null,
    traceHref = null,
    conversationHref = null,
    spanHref = null,
    userHref = null,
  } = $props<{
    traceId?: string | null;
    conversationId?: string | null;
    spanId?: string | null;
    userId?: string | null;
    traceHref?: string | null;
    conversationHref?: string | null;
    spanHref?: string | null;
    userHref?: string | null;
  }>();

  let copiedKey: IdentifierItem['key'] | null = $state(null);
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const identifiers = $derived.by<IdentifierItem[]>(() => [
    { key: 'trace', label: 'Trace ID', value: traceId, href: traceHref },
    {
      key: 'conversation',
      label: 'Conversation ID',
      value: conversationId,
      href: conversationHref,
    },
    { key: 'span', label: 'Span ID', value: spanId, href: spanHref },
    { key: 'user', label: 'User ID', value: userId, href: userHref },
  ]);

  onDestroy(() => {
    if (copyResetTimer) clearTimeout(copyResetTimer);
  });

  async function copyIdentifier(item: IdentifierItem): Promise<void> {
    if (!item.value) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the ID and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(item.value);
      copiedKey = item.key;
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        if (copiedKey === item.key) copiedKey = null;
      }, 1200);
    } catch {
      toast.error('Clipboard permission was denied. Select the ID and copy it manually.');
    }
  }
</script>

<HoverCard.Root openDelay={100} closeDelay={180}>
  <HoverCard.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="sm"
        class="h-6 gap-1 rounded-md bg-muted/50 px-1.5 font-mono text-caption font-medium text-muted-foreground shadow-none hover:bg-muted hover:text-foreground"
        aria-label="Show trace identifiers"
        title="Show trace identifiers"
      >
        <span>IDs</span>
        <Link2 class="size-3" />
      </Button>
    {/snippet}
  </HoverCard.Trigger>

  <HoverCard.Content
    align="start"
    sideOffset={4}
    class="w-[28rem] max-w-[calc(100vw-1rem)] gap-0 rounded-lg border border-border bg-card p-1 shadow-md"
  >
    <span class="sr-only">Trace identifiers</span>
    <div class="grid min-w-0">
      {#each identifiers as item (item.key)}
        <div
          class="group grid h-7 min-w-0 grid-cols-[6.25rem_minmax(0,1fr)_1.5rem] items-center gap-1.5 rounded px-1.5 hover:bg-muted/40"
        >
          <span class="whitespace-nowrap text-caption text-muted-foreground">{item.label}</span>

          {#if item.value}
            {#if item.href}
              <a
                href={item.href}
                class="min-w-0 truncate font-mono text-caption text-foreground underline-offset-4 hover:underline"
                title={`Open ${item.label}: ${item.value}`}
              >
                {item.value}
              </a>
            {:else}
              <code class="min-w-0 truncate text-caption text-foreground" title={item.value}>
                {item.value}
              </code>
            {/if}
          {:else}
            <span class="min-w-0 truncate font-mono text-caption text-muted-foreground">—</span>
          {/if}

          {#if item.value}
            <Button
              variant="ghost"
              size="icon-xs"
              class="size-6 text-muted-foreground opacity-70 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
              aria-label={`Copy ${item.label}`}
              title={copiedKey === item.key ? 'Copied' : `Copy ${item.label}`}
              onclick={() => copyIdentifier(item)}
            >
              {#if copiedKey === item.key}
                <Check class="size-3 text-success" />
              {:else}
                <Copy class="size-3" />
              {/if}
            </Button>
          {:else}
            <span aria-hidden="true"></span>
          {/if}
        </div>
      {/each}
    </div>
  </HoverCard.Content>
</HoverCard.Root>
