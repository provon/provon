<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import { cn } from '$lib/utils';
  import type { TodoCardItem, TodoDetails } from './task-tools';

  let { details }: { details: TodoDetails } = $props();

  const STATUS_LABELS: Record<TodoCardItem['status'], string> = {
    pending: 'Pending',
    in_progress: 'In progress',
    completed: 'Completed',
  };

  function changeLabel(change: NonNullable<TodoCardItem['change']>): string {
    switch (change) {
      case 'added':
        return 'Added';
      case 'updated':
        return 'Status changed';
      case 'moved':
        return 'Reordered';
      default:
        return 'Removed';
    }
  }

  function changeClass(change: NonNullable<TodoCardItem['change']>): string {
    switch (change) {
      case 'added':
        return 'text-success-muted-foreground';
      case 'removed':
        return 'text-destructive-muted-foreground';
      default:
        return 'text-info-muted-foreground';
    }
  }
</script>

<div class="flex flex-col gap-2 rounded-md border border-border-subtle bg-muted/10 px-3 py-2.5">
  <span class="text-caption text-muted-foreground">{details.caption}</span>
  {#if details.items.length === 0}
    <p class="m-0 text-caption text-muted-foreground">{details.empty}</p>
  {:else}
    <ul class="m-0 flex list-none flex-col gap-1.5 p-0">
      {#each details.items as item (item.content)}
        <li class="flex items-start gap-2 text-label leading-5">
          <span class="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
            {#if item.status === 'completed'}
              <Check class="size-3.5 text-success" />
            {:else if item.status === 'in_progress'}
              <LoaderCircle class="size-3.5 animate-spin text-info" />
            {:else}
              <span class="size-1.5 rounded-full bg-muted-foreground"></span>
            {/if}
          </span>
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              class={cn(
                'break-words text-foreground',
                item.change === 'removed' && 'text-muted-foreground line-through',
              )}
            >
              {item.content}
            </span>
            <span class="flex flex-wrap items-center gap-x-1.5 text-caption text-muted-foreground">
              {#if item.change}
                <span class={changeClass(item.change)}>{changeLabel(item.change)}</span>
                <span aria-hidden="true">·</span>
              {/if}
              {#if item.previousStatus}
                <span>{item.previousStatus}</span>
                <span aria-hidden="true">→</span>
              {/if}
              <span>{STATUS_LABELS[item.status]}</span>
            </span>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
  {#if details.unchanged.length > 0}
    <details class="text-caption text-muted-foreground">
      <summary class="cursor-pointer select-none">
        {details.unchanged.length} unchanged
      </summary>
      <ul class="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
        {#each details.unchanged as item (item.content)}
          <li class="flex items-center gap-2 text-label leading-5">
            <Check class="size-3.5 shrink-0 text-success" aria-hidden="true" />
            <span class="min-w-0 break-words text-muted-foreground">{item.content}</span>
          </li>
        {/each}
      </ul>
    </details>
  {/if}
</div>
