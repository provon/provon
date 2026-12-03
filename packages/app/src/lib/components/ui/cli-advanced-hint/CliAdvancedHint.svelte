<script lang="ts">
  import { onDestroy } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import Terminal from '@lucide/svelte/icons/terminal';
  import { Button } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';
  import { toast } from 'svelte-sonner';

  let {
    title = 'Advanced via CLI',
    description,
    command,
    variant = 'card',
  }: {
    title?: string;
    description?: string;
    command: string;
    /**
     * `card` (default): dashed-bordered card used inside dialogs and forms.
     * `plain`: borderless row used inside a popover that supplies its own
     * dividers and background.
     */
    variant?: 'card' | 'plain';
  } = $props();

  let copied = $state(false);
  let timer: number | null = null;

  onDestroy(() => {
    if (timer !== null) window.clearTimeout(timer);
  });

  async function copyCommand(): Promise<void> {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(command);
      copied = true;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => (copied = false), 1500);
    } catch {
      toast.error('Could not copy the CLI command.');
    }
  }
</script>

<div
  class={cn(
    variant === 'card' && 'rounded-md border border-dashed bg-muted/15 p-3',
    variant === 'plain' && 'px-1 py-2.5',
  )}
>
  <div class={cn('flex gap-2', description ? 'items-start' : 'items-center')}>
    <Terminal class={cn('size-4 shrink-0 text-muted-foreground', description && 'mt-0.5')} />
    <div class="min-w-0 flex-1">
      <p class="text-label font-medium text-foreground">{title}</p>
      {#if description}
        <p class="mt-0.5 text-caption leading-relaxed text-muted-foreground">{description}</p>
      {/if}
    </div>
    <Button variant="ghost" size="sm" class="h-7 shrink-0 gap-1.5" onclick={copyCommand}>
      {#if copied}<Check class="size-3.5 text-success" />{:else}<Copy class="size-3.5" />{/if}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  </div>
  <code
    class={cn(
      'mt-2 block overflow-x-auto rounded px-2.5 py-2 text-caption text-foreground',
      variant === 'card' ? 'bg-background' : 'bg-muted',
    )}
  >
    {command}
  </code>
</div>
