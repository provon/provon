<script lang="ts">
  import { cn } from '$lib/utils';

  let {
    input,
    output,
    error = false,
  }: {
    input: string | null;
    output: string | null;
    error?: boolean;
  } = $props();
</script>

{#if input !== null || output !== null}
  <div class="flex flex-col overflow-hidden rounded-md border border-border-subtle bg-muted/10">
    {#if input !== null}
      <div class="flex flex-col gap-1 px-3 py-2">
        <span class="text-micro font-medium text-muted-foreground">IN</span>
        <pre
          class="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-caption leading-5 text-foreground">{input}</pre
        >
      </div>
    {/if}
    {#if input !== null && output !== null}
      <div class="h-px bg-border-subtle"></div>
    {/if}
    {#if output !== null}
      <div class="flex flex-col gap-1 px-3 py-2">
        <span class="text-micro font-medium text-muted-foreground">OUT</span>
        <pre
          class={cn(
            'm-0 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-caption leading-5',
            error ? 'text-destructive-muted-foreground' : 'text-foreground',
          )}>{output}</pre
        >
      </div>
    {/if}
  </div>
{/if}
