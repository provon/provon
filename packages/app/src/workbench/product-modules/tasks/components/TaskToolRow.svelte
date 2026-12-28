<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text';
  import Globe from '@lucide/svelte/icons/globe';
  import ListTodo from '@lucide/svelte/icons/list-todo';
  import PencilLine from '@lucide/svelte/icons/pencil-line';
  import Search from '@lucide/svelte/icons/search';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import Terminal from '@lucide/svelte/icons/terminal';
  import { cn } from '$lib/utils';
  import TaskDiffBlock from './TaskDiffBlock.svelte';
  import TaskDisclosureRow from './TaskDisclosureRow.svelte';
  import TaskPlainIo from './TaskPlainIo.svelte';
  import TaskReadBlock from './TaskReadBlock.svelte';
  import TaskSearchBlock from './TaskSearchBlock.svelte';
  import TaskTerminalBlock from './TaskTerminalBlock.svelte';
  import TaskTodoDetails from './TaskTodoDetails.svelte';
  import type { TaskToolItem } from './task-transcript';
  import { classifyTool, type ToolCard } from './task-tools';

  let { item }: { item: TaskToolItem } = $props();

  let expanded = $state(false);

  const kind = $derived(classifyTool(item.name));
  const expandable = $derived(hasBody(item.card));
  const open = $derived(expanded && expandable);
  const failureSummary = $derived(
    item.state === 'error' ? item.errorSummary ?? null : null,
  );
  const shownSummary = $derived(failureSummary ?? item.summary);

  function hasBody(card: ToolCard): boolean {
    switch (card.kind) {
      case 'diff':
        return card.files.length > 0;
      case 'read':
        return card.lines.length > 0;
      case 'io':
        return card.input !== null || card.output !== null;
      default:
        return true;
    }
  }
</script>

<TaskDisclosureRow
  title={item.title}
  open={open}
  {expandable}
  running={item.state === 'running'}
  onToggle={() => {
    if (expandable) expanded = !expanded;
  }}
  expandOnRowClick
  keepContentWhenOpen
>
  {#snippet icon()}
    {#if item.card.kind === 'terminal'}
      <Terminal class="size-3.5" />
    {:else if item.card.kind === 'diff'}
      <PencilLine class="size-3.5" />
    {:else if item.card.kind === 'read'}
      <FileText class="size-3.5" />
    {:else if item.card.kind === 'search' || kind === 'grep' || kind === 'glob'}
      <Search class="size-3.5" />
    {:else if item.card.kind === 'todo' || kind === 'todo'}
      <ListTodo class="size-3.5" />
    {:else if kind === 'webFetch' || kind === 'webSearch'}
      <Globe class="size-3.5" />
    {:else}
      <Sparkles class="size-3.5" />
    {/if}
  {/snippet}

  {#snippet collapsedContent()}
    {#if shownSummary}
      <span class="mx-2 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true"></span>
      <span
        class={cn(
          'min-w-0 truncate text-label leading-5',
          failureSummary !== null && 'text-destructive-muted-foreground',
          item.state === 'stopped' && 'text-muted-foreground',
        )}
      >
        {shownSummary}
      </span>
    {/if}
    {#if item.exitLabel}
      <span
        class="ml-2 shrink-0 rounded-md bg-destructive-muted px-1.5 py-0.5 font-mono text-micro leading-4 text-destructive-muted-foreground"
      >
        {item.exitLabel}
      </span>
    {/if}
    {#if item.summarySuffix}
      <span class="ml-2 shrink-0 truncate text-caption text-muted-foreground">
        {item.summarySuffix}
      </span>
    {/if}
    {#if item.diffTotals}
      <span class="ml-2 inline-flex shrink-0 items-center gap-1 font-mono text-caption tabular-nums">
        <span class="text-success-muted-foreground">+{item.diffTotals.added}</span>
        <span class="text-destructive-muted-foreground">-{item.diffTotals.removed}</span>
      </span>
    {/if}
  {/snippet}

  {#snippet children()}
    <div class="min-w-0 pb-1 pl-6 pt-1">
      {#if item.card.kind === 'terminal'}
        <TaskTerminalBlock card={item.card} />
      {:else if item.card.kind === 'diff'}
        <TaskDiffBlock files={item.card.files} />
      {:else if item.card.kind === 'read'}
        <TaskReadBlock
          label={item.card.label}
          lines={item.card.lines}
          totalLines={item.card.totalLines}
        />
      {:else if item.card.kind === 'search'}
        <TaskSearchBlock card={item.card} />
      {:else if item.card.kind === 'todo'}
        <TaskTodoDetails details={item.card.details} />
      {:else}
        <TaskPlainIo
          input={item.card.input}
          output={item.card.output}
          error={item.state === 'error'}
        />
      {/if}
    </div>
  {/snippet}
</TaskDisclosureRow>
