<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import type { TodoItemView } from './task-tools';

  let { todos }: { todos: readonly TodoItemView[] } = $props();

  let collapsed = $state(true);

  const progress = $derived.by(() => {
    const done = todos.filter((item) => item.status === 'completed').length;
    const active = todos.filter((item) => item.status === 'in_progress').length;
    const pending = todos.length - done - active;
    const parts: string[] = [];
    if (done > 0) parts.push(`${done} completed`);
    if (active > 0) parts.push(`${active} in progress`);
    if (pending > 0) parts.push(`${pending} pending`);
    return parts.join(' · ');
  });
</script>

<section class="sticky bottom-6 z-(--z-overlay) mx-auto w-full max-w-2xl" aria-label="To-dos">
  <div class="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2.5 shadow-sm">
    <button
      type="button"
      class="flex w-full items-center gap-2.5 border-0 bg-transparent p-0 text-left focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
      aria-expanded={!collapsed}
      onclick={() => (collapsed = !collapsed)}
    >
      <ListTodo class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="shrink-0 text-label font-medium text-foreground">To-dos</span>
      <span class="min-w-0 flex-1 truncate text-label text-muted-foreground">{progress}</span>
      {#if collapsed}
        <ChevronUp class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else}
        <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/if}
    </button>
    {#if !collapsed}
      <ul class="m-0 flex max-h-44 list-none flex-col gap-2 overflow-y-auto p-0">
        {#each todos as item (item.content)}
          <li class="flex min-w-0 items-center gap-2.5 text-label leading-5 text-muted-foreground">
            <span class="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
              {#if item.status === 'completed'}
                <Check class="size-3.5 text-success" />
              {:else if item.status === 'in_progress'}
                <LoaderCircle class="size-3.5 animate-spin text-info" />
              {:else}
                <span class="size-1.5 rounded-full bg-muted-foreground"></span>
              {/if}
            </span>
            <span class="min-w-0 truncate">{item.content}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
