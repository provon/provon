<script lang="ts">
  import { onDestroy } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Copy from '@lucide/svelte/icons/copy';
  import Wrench from '@lucide/svelte/icons/wrench';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import JsonCodeBlock from '$lib/components/data-views/JsonCodeBlock.svelte';
  import { prettyJson } from '$lib/utils/format';
  import {
    parseToolDefinitions,
    toolDefinitionPreview,
    toolParameterDefinitions,
  } from './chat-message';
  import { toast } from 'svelte-sonner';
  import DetailRowCopyButton from './DetailRowCopyButton.svelte';

  let {
    value,
    mode,
  }: {
    value: unknown;
    mode: 'formatted' | 'json';
  } = $props();

  const tools = $derived(parseToolDefinitions(value));
  let expandedTools = $state<Set<number>>(new Set());
  let copiedToolKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  const allToolsExpanded = $derived(tools.length > 0 && expandedTools.size === tools.length);

  function toggleAllTools(): void {
    expandedTools = allToolsExpanded ? new Set() : new Set(tools.map((_, index) => index));
  }

  function toggleTool(index: number): void {
    const next = new Set(expandedTools);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    expandedTools = next;
  }

  async function copyToolDefinition(key: string, definition: unknown): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the definition and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(prettyJson(definition));
      copiedToolKey = key;
      if (copiedTimer !== null) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copiedToolKey = null;
        copiedTimer = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the definition and copy it manually.');
    }
  }

  onDestroy(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer);
  });
</script>

<div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
  <div class="flex h-9 items-center justify-between gap-2 border-b border-border/50 bg-muted/40 pl-3 pr-1.5">
    <div class="flex min-w-0 items-center gap-1.5">
      <Wrench class="size-3 text-muted-foreground" />
      <h5 class="m-0 text-caption font-semibold text-foreground">Tools</h5>
      {#if tools.length > 0}
        <Badge variant="outline" class="h-4 min-w-4 px-1.5 normal-case tracking-normal">
          {tools.length}
        </Badge>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon-xs"
        class="text-muted-foreground hover:text-foreground"
        title={copiedToolKey === 'all' ? 'Copied' : 'Copy all tool definitions'}
        aria-label={copiedToolKey === 'all' ? 'Tool definitions copied' : 'Copy all tool definitions'}
        onclick={() => copyToolDefinition('all', value)}
      >
        {#if copiedToolKey === 'all'}
          <Check class="size-3 text-success" />
        {:else}
          <Copy class="size-3" />
        {/if}
      </Button>
      {#if mode === 'formatted' && tools.length > 0}
        <Button
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          title={allToolsExpanded ? 'Collapse all tools' : 'Expand all tools'}
          aria-label={allToolsExpanded ? 'Collapse all tools' : 'Expand all tools'}
          aria-pressed={allToolsExpanded}
          onclick={toggleAllTools}
        >
          {#if allToolsExpanded}
            <ChevronsDownUp class="size-3" />
          {:else}
            <ChevronsUpDown class="size-3" />
          {/if}
        </Button>
      {/if}
    </div>
  </div>

  {#if mode === 'json' || tools.length === 0}
    <JsonCodeBlock
      {value}
      maxHeight="none"
      class="rounded-none border-0 bg-transparent shadow-none"
      preClass="p-3 text-caption"
    />
  {:else}
    <div>
      {#each tools as tool, toolIndex (toolIndex)}
        {@const toolKey = `tool-${toolIndex}`}
        {@const isExpanded = expandedTools.has(toolIndex)}
        {@const parameters = toolParameterDefinitions(tool)}
        <div class="border-b border-border/50 last:border-b-0">
          <div class="detail-copy-row flex min-h-9 min-w-0 items-center transition-colors hover:bg-muted/40">
            <button
              type="button"
              class="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
              aria-expanded={isExpanded}
              aria-controls={`${toolKey}-definition`}
              onclick={() => toggleTool(toolIndex)}
            >
              <span class="shrink-0 font-mono text-label font-medium text-foreground">
                {tool.name}
              </span>
              <span class="min-w-0 flex-1 truncate text-caption text-muted-foreground" title={toolDefinitionPreview(tool)}>
                {toolDefinitionPreview(tool)}
              </span>
            </button>
            <div class="flex shrink-0 items-center pr-1.5">
              <DetailRowCopyButton
                copied={copiedToolKey === toolKey}
                label={`Copy ${tool.name} definition`}
                onclick={() => copyToolDefinition(toolKey, tool.raw)}
              />
              <Button
                variant="ghost"
                size="icon-xs"
                class="text-muted-foreground hover:bg-transparent hover:text-foreground"
                title={isExpanded ? `Collapse ${tool.name}` : `Expand ${tool.name}`}
                aria-label={isExpanded ? `Collapse ${tool.name}` : `Expand ${tool.name}`}
                aria-expanded={isExpanded}
                aria-controls={`${toolKey}-definition`}
                onclick={() => toggleTool(toolIndex)}
              >
                <ChevronDown class="size-3 transition-transform {isExpanded ? 'rotate-180' : ''}" />
              </Button>
            </div>
          </div>
          {#if isExpanded}
            <div
              id={`${toolKey}-definition`}
              class="max-h-80 overflow-y-auto overscroll-contain border-t border-border/40 bg-muted/40 px-3 py-3"
            >
              {#if tool.description}
                <p class="mb-3 whitespace-pre-wrap text-label leading-relaxed text-foreground">
                  {tool.description}
                </p>
              {/if}
              {#if parameters.length > 0}
                <div class="flex flex-col gap-2">
                  {#each parameters as parameter (parameter.name)}
                    <section class="overflow-hidden rounded-lg border border-border/70 bg-card">
                      <div class="bg-muted/40 px-3 py-1.5">
                        <code class="text-label text-foreground">
                          {#if parameter.required}
                            <span class="text-destructive" aria-label="Required">*</span>
                          {/if}{parameter.name}
                        </code>
                      </div>
                      <dl class="m-0 divide-y divide-border/40">
                        <div class="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 px-3 py-1.5">
                          <dt class="text-caption font-medium text-muted-foreground">Type</dt>
                          <dd class="m-0 min-w-0 break-words font-mono text-caption text-foreground">
                            {parameter.type}
                          </dd>
                        </div>
                        {#if parameter.description}
                          <div class="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 px-3 py-1.5">
                            <dt class="text-caption font-medium text-muted-foreground">Description</dt>
                            <dd class="m-0 min-w-0 whitespace-pre-wrap break-words text-caption leading-relaxed text-foreground">
                              {parameter.description}
                            </dd>
                          </div>
                        {/if}
                        {#if parameter.itemType}
                          <div class="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 px-3 py-1.5">
                            <dt class="text-caption font-medium text-muted-foreground">Items</dt>
                            <dd class="m-0 min-w-0">
                              <span class="mr-2 text-caption font-medium text-foreground">type</span>
                              <code class="text-caption text-muted-foreground">{parameter.itemType}</code>
                            </dd>
                          </div>
                        {/if}
                        {#if parameter.enumValues}
                          <div class="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 px-3 py-1.5">
                            <dt class="text-caption font-medium text-muted-foreground">Options</dt>
                            <dd class="m-0 min-w-0 break-words font-mono text-caption text-foreground">
                              {parameter.enumValues.map((option) => prettyJson(option)).join(', ')}
                            </dd>
                          </div>
                        {/if}
                        {#if parameter.hasDefault}
                          <div class="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 px-3 py-1.5">
                            <dt class="text-caption font-medium text-muted-foreground">Default</dt>
                            <dd class="m-0 min-w-0 break-words font-mono text-caption text-foreground">
                              {prettyJson(parameter.defaultValue)}
                            </dd>
                          </div>
                        {/if}
                      </dl>
                    </section>
                  {/each}
                </div>
              {:else}
                <JsonCodeBlock
                  value={tool.parameters ?? tool.raw}
                  maxHeight="none"
                  class="border-border/40 bg-muted/10 shadow-none"
                  preClass="text-caption text-foreground"
                />
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
