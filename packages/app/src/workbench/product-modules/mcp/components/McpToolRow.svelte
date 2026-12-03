<script lang="ts" generics="T extends McpToolDetailsView">
  import type { Snippet } from 'svelte';
  import { cn } from '$lib/utils';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Wrench from '@lucide/svelte/icons/wrench';
  import type { McpToolDetailsView } from '../mcp-view-model';

  let { tool, trailing }: { tool: T; trailing?: Snippet<[T]> } = $props();

  let open = $state(false);

  const expandable = $derived(tool.parameters.length > 0);

  function toggle() {
    if (expandable) open = !open;
  }
</script>

<div
  class={cn(
    'rounded-2xl border border-border/60 transition-colors hover:bg-card',
    open && 'bg-card',
  )}
>
  <div class="flex items-center gap-2 p-2.5 pl-3">
    <button
      type="button"
      class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none disabled:cursor-default"
      onclick={toggle}
      disabled={!expandable}
      aria-expanded={expandable ? open : undefined}
      aria-controls={expandable ? `tool-params-${tool.id}` : undefined}
    >
      <span
        class="flex h-9 min-w-11 shrink-0 items-center justify-center rounded-lg bg-muted px-2 font-mono text-micro font-semibold text-muted-foreground"
      >
        {#if tool.httpMethod}
          {tool.httpMethod}
        {:else}
          <Wrench class="size-4" />
        {/if}
      </span>
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate text-subhead font-medium">{tool.title}</span>
          <code
            class="hidden shrink-0 rounded bg-muted/70 px-1 py-px font-mono text-micro text-muted-foreground sm:inline"
          >
            {tool.name}
          </code>
        </span>
        {#if tool.description}
          <span
            class="mt-0.5 block truncate text-label text-muted-foreground"
            title={tool.description}
          >
            {tool.description}
          </span>
        {/if}
        {#if tool.httpPath}
          <span class="mt-0.5 block truncate font-mono text-micro text-muted-foreground">
            {tool.httpPath}
          </span>
        {/if}
      </span>
      {#if expandable}
        <ChevronDown
          class={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
            open && 'rotate-180',
          )}
          aria-hidden="true"
        />
      {/if}
    </button>

    <div class="flex shrink-0 items-center gap-2">
      {@render trailing?.(tool)}
    </div>
  </div>

  {#if open && expandable}
    <div id={`tool-params-${tool.id}`} class="px-2 pb-2">
      <div class="rounded-xl bg-muted/40 p-3">
        <p class="text-caption text-muted-foreground">
          Parameters · {tool.parameters.length}
        </p>
        <ul class="mt-2 space-y-3">
          {#each tool.parameters as parameter (parameter.name)}
            <li class="min-w-0">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <code class="font-mono text-label font-medium text-foreground">{parameter.name}</code>
                <span class="text-micro text-muted-foreground">{parameter.type}</span>
                {#if parameter.required}
                  <span class="text-micro font-medium text-warning">Required</span>
                {:else}
                  <span class="text-micro text-muted-foreground">Optional</span>
                {/if}
              </div>
              {#if parameter.description}
                <p class="mt-0.5 text-caption leading-snug text-muted-foreground">
                  {parameter.description}
                </p>
              {/if}
              {#if parameter.enumValues.length > 0 || parameter.defaultValue !== null}
                <div class="mt-1 flex flex-col gap-0.5 text-micro text-muted-foreground">
                  {#if parameter.enumValues.length > 0}
                    <p>
                      One of:
                      {#each parameter.enumValues as value, index (value)}
                        <code class="font-mono">{value}</code>{index < parameter.enumValues.length - 1
                          ? ', '
                          : ''}
                      {/each}
                    </p>
                  {/if}
                  {#if parameter.defaultValue !== null}
                    <p>
                      Default:
                      <code class="font-mono">{parameter.defaultValue}</code>
                    </p>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {/if}
</div>
