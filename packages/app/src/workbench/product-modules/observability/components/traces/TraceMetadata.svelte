<script lang="ts">
  import { onDestroy } from 'svelte';
  import Braces from '@lucide/svelte/icons/braces';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Copy from '@lucide/svelte/icons/copy';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import JsonCodeBlock from '$lib/components/data-views/JsonCodeBlock.svelte';
  import { formatDate, prettyJson } from '$lib/utils/format';
  import { toast } from 'svelte-sonner';
  import { epochMillisMetadata, formattedMetadataFields } from './span-metadata';
  import DetailRowCopyButton from './DetailRowCopyButton.svelte';

  let {
    value,
    mode,
  }: {
    value: Record<string, unknown>;
    mode: 'formatted' | 'json';
  } = $props();

  const entries = $derived(Object.entries(value));
  let expandedFields = $state<Set<number>>(new Set());
  let copiedFieldKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  function isExpandable(fieldValue: unknown): boolean {
    return fieldValue !== null && typeof fieldValue === 'object';
  }

  function valueSummary(fieldValue: unknown): string {
    if (fieldValue === null) return 'null';
    if (Array.isArray(fieldValue)) {
      return fieldValue.length === 1 ? '1 item' : `${fieldValue.length} items`;
    }
    if (typeof fieldValue === 'object') {
      const fieldCount = Object.keys(fieldValue).length;
      return fieldCount === 1 ? '1 field' : `${fieldCount} fields`;
    }
    if (typeof fieldValue === 'string') return fieldValue || '""';
    return String(fieldValue);
  }

  // Formatted-mode summary: epoch millisecond fields read as timestamps while
  // every other value keeps the raw scalar/collection summary.
  function displaySummary(path: string, fieldValue: unknown): string {
    const epochMs = epochMillisMetadata(path, fieldValue);
    return epochMs !== null ? formatDate(epochMs) : valueSummary(fieldValue);
  }

  function toggleField(index: number): void {
    const next = new Set(expandedFields);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    expandedFields = next;
  }

  async function copyMetadata(key: string, fieldValue: unknown): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Select the metadata and copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(prettyJson(fieldValue));
      copiedFieldKey = key;
      if (copiedTimer !== null) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copiedFieldKey = null;
        copiedTimer = null;
      }, 1500);
    } catch {
      toast.error('Clipboard permission was denied. Select the metadata and copy it manually.');
    }
  }

  onDestroy(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer);
  });
</script>

<div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
  <div class="flex h-9 items-center justify-between gap-2 border-b border-border/50 bg-muted/40 pl-3 pr-1.5">
    <div class="flex min-w-0 items-center gap-1.5">
      <Braces class="size-3 text-muted-foreground" />
      <h5 class="m-0 text-caption font-semibold text-foreground">Fields</h5>
      <Badge variant="outline" class="h-4 min-w-4 px-1.5 normal-case tracking-normal">
        {entries.length}
      </Badge>
    </div>
    <Button
      variant="ghost"
      size="icon-xs"
      class="text-muted-foreground hover:text-foreground"
      title={copiedFieldKey === 'all' ? 'Copied' : 'Copy all metadata'}
      aria-label={copiedFieldKey === 'all' ? 'Metadata copied' : 'Copy all metadata'}
      onclick={() => copyMetadata('all', value)}
    >
      {#if copiedFieldKey === 'all'}
        <Check class="size-3 text-success" />
      {:else}
        <Copy class="size-3" />
      {/if}
    </Button>
  </div>

  {#if mode === 'json'}
    <JsonCodeBlock
      {value}
      maxHeight="none"
      class="rounded-none border-0 bg-transparent shadow-none"
      preClass="p-3 text-caption"
    />
  {:else}
    <div>
      {#each entries as [fieldName, fieldValue], fieldIndex (fieldName)}
        {@const fieldKey = `metadata-${fieldIndex}`}
        {@const expandable = isExpandable(fieldValue)}
        {@const isExpanded = expandedFields.has(fieldIndex)}
        {@const formattedFields = expandable ? formattedMetadataFields(fieldValue) : []}
        <div class="border-b border-border/50 last:border-b-0">
          <div class="detail-copy-row flex min-h-9 min-w-0 items-center transition-colors hover:bg-muted/40">
            {#if expandable}
              <button
                type="button"
                class="grid min-h-9 min-w-0 flex-1 grid-cols-[minmax(7rem,0.38fr)_minmax(0,1fr)] items-center gap-3 px-3 py-1.5 text-left"
                aria-expanded={isExpanded}
                aria-controls={`${fieldKey}-content`}
                onclick={() => toggleField(fieldIndex)}
              >
                <code class="truncate text-caption font-medium text-foreground" title={fieldName}>
                  {fieldName}
                </code>
                <span class="truncate text-caption text-muted-foreground">
                  {displaySummary(fieldName, fieldValue)}
                </span>
              </button>
            {:else}
              <div class="grid min-h-9 min-w-0 flex-1 grid-cols-[minmax(7rem,0.38fr)_minmax(0,1fr)] items-center gap-3 px-3 py-1.5">
                <code class="truncate text-caption font-medium text-foreground" title={fieldName}>
                  {fieldName}
                </code>
                <span class="truncate font-mono text-caption text-muted-foreground" title={valueSummary(fieldValue)}>
                  {displaySummary(fieldName, fieldValue)}
                </span>
              </div>
            {/if}
            <div class="flex shrink-0 items-center pr-1.5">
              <DetailRowCopyButton
                copied={copiedFieldKey === fieldKey}
                hasTrailingControl={expandable}
                label={`Copy ${fieldName}`}
                onclick={() => copyMetadata(fieldKey, fieldValue)}
              />
              {#if expandable}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="text-muted-foreground hover:bg-transparent hover:text-foreground"
                  title={isExpanded ? `Collapse ${fieldName}` : `Expand ${fieldName}`}
                  aria-label={isExpanded ? `Collapse ${fieldName}` : `Expand ${fieldName}`}
                  aria-expanded={isExpanded}
                  aria-controls={`${fieldKey}-content`}
                  onclick={() => toggleField(fieldIndex)}
                >
                  <ChevronDown class="size-3 transition-transform {isExpanded ? 'rotate-180' : ''}" />
                </Button>
              {/if}
            </div>
          </div>
          {#if expandable && isExpanded}
            <div
              id={`${fieldKey}-content`}
              class="max-h-80 overflow-y-auto overscroll-contain border-t border-border/40 bg-muted/40"
            >
              <dl class="m-0 divide-y divide-border/40">
                {#each formattedFields as field (field.path)}
                  <div class="grid min-w-0 grid-cols-[minmax(7rem,0.38fr)_minmax(0,1fr)] gap-3 px-3 py-1.5">
                    <dt class="min-w-0 truncate font-mono text-caption font-medium text-foreground" title={field.path}>
                      {field.path || 'value'}
                    </dt>
                    <dd class="m-0 min-w-0 whitespace-pre-wrap break-words font-mono text-caption text-muted-foreground">
                      {displaySummary(field.path, field.value)}
                    </dd>
                  </div>
                {/each}
              </dl>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
