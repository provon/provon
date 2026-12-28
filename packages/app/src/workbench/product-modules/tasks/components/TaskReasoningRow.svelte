<script lang="ts">
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import TaskDisclosureRow from './TaskDisclosureRow.svelte';
  import TaskMarkdown from './TaskMarkdown.svelte';

  let { text, running = false }: { text: string; running?: boolean } = $props();

  let open = $state(false);
  const summary = $derived(reasoningSummary(text, running));

  function reasoningSummary(value: string, active: boolean): string {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (active) {
      const paragraphs = trimmed.split(/\r?\n[\t ]*\r?\n/);
      for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
        const first = paragraphs[index]?.split('\n')[0]?.trim();
        if (first) return first.replaceAll('**', '');
      }
    }
    return (trimmed.split('\n')[0] ?? '').trim().replaceAll('**', '');
  }
</script>

<div class="flex min-w-0 flex-col" data-variant="think" data-state={running ? 'running' : 'ok'}>
  <TaskDisclosureRow
    title="Think"
    {open}
    {running}
    onToggle={() => (open = !open)}
    expandOnRowClick
  >
    {#snippet icon()}
      <Sparkles class="size-3.5" />
    {/snippet}
    {#snippet collapsedContent()}
      {#if summary}
        <span class="mx-2 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true"></span>
        <span class="min-w-0 truncate text-label leading-5">{summary}</span>
      {/if}
    {/snippet}
    {#snippet children()}
      <div class="min-w-0 pb-1 pl-6 pt-1">
        <TaskMarkdown text={text} compact />
      </div>
    {/snippet}
  </TaskDisclosureRow>
</div>
