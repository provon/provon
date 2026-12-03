<script lang="ts">
  import { cn } from '$lib/utils';
  import {
    isJsonObject,
    itemLabel,
    keyLabel,
    type JsonPrimitive,
    type JsonValue,
    type ParsedJsonContent,
  } from './json-rendering';

  type Presentation = 'code' | 'tree';

  let {
    content,
    presentation = 'code',
    maxHeight = '320px',
    class: className = '',
    preClass = '',
    onBeforeNodeToggle = null,
    onNodeToggle = null,
  }: {
    content: ParsedJsonContent;
    presentation?: Presentation;
    maxHeight?: string;
    class?: string;
    preClass?: string;
    onBeforeNodeToggle?: ((event: PointerEvent | KeyboardEvent) => void) | null;
    onNodeToggle?: (() => void) | null;
  } = $props();

  const formattedValue = $derived(content.kind === 'json' ? JSON.stringify(content.value, null, 2) : content.text);

  function handleBeforeNodeToggle(event: PointerEvent | KeyboardEvent): void {
    onBeforeNodeToggle?.(event);
  }

  function handleNodeToggle(): void {
    onNodeToggle?.();
  }
</script>

{#if presentation === 'tree'}
  <div class={cn('json-value-tree overflow-auto', className)} style:max-height={maxHeight}>
    {#if content.kind === 'json'}
      {@render node(content.value, null)}
    {:else}
      <span class={content.kind === 'empty' ? 'json-empty' : 'json-text'}>{content.text}</span>
    {/if}
  </div>
{:else}
  <pre
    class={cn(
      'm-0 overflow-auto whitespace-pre-wrap break-words font-mono leading-relaxed text-muted-foreground select-text',
      preClass,
    )}
    style:max-height={maxHeight}
  >{formattedValue}</pre>
{/if}

{#snippet node(current: JsonValue, label: string | number | null)}
  {#if Array.isArray(current)}
    {@const count = current.length}
    {#if count === 0}
      <div class="json-row">
        <span class="json-caret-slot" aria-hidden="true"></span>
        {@render labelPrefix(label)}
        <span class="json-bracket">[]</span>
      </div>
    {:else}
      <details class="json-node" open ontoggle={handleNodeToggle}>
        <summary class="json-summary" onpointerdown={handleBeforeNodeToggle} onkeydown={handleBeforeNodeToggle}>
          <span class="json-caret-slot" aria-hidden="true"><span class="json-caret"></span></span>
          {@render labelPrefix(label)}
          <span class="json-bracket">[</span>
          <span class="json-count">{itemLabel(count)}</span>
        </summary>
        <div class="json-children">
          {#each current as child, index}
            {@render node(child, index)}
          {/each}
        </div>
        <div class="json-row json-close">
          <span class="json-caret-slot" aria-hidden="true"></span>
          <span class="json-bracket">]</span>
        </div>
      </details>
    {/if}
  {:else if isJsonObject(current)}
    {@const entries = Object.entries(current)}
    {#if entries.length === 0}
      <div class="json-row">
        <span class="json-caret-slot" aria-hidden="true"></span>
        {@render labelPrefix(label)}
        <span class="json-bracket">{'{}'}</span>
      </div>
    {:else}
      <details class="json-node" open ontoggle={handleNodeToggle}>
        <summary class="json-summary" onpointerdown={handleBeforeNodeToggle} onkeydown={handleBeforeNodeToggle}>
          <span class="json-caret-slot" aria-hidden="true"><span class="json-caret"></span></span>
          {@render labelPrefix(label)}
          <span class="json-bracket">{'{'}</span>
          <span class="json-count">{keyLabel(entries.length)}</span>
        </summary>
        <div class="json-children">
          {#each entries as [key, child]}
            {@render node(child, key)}
          {/each}
        </div>
        <div class="json-row json-close">
          <span class="json-caret-slot" aria-hidden="true"></span>
          <span class="json-bracket">{'}'}</span>
        </div>
      </details>
    {/if}
  {:else}
    <div class="json-row">
      <span class="json-caret-slot" aria-hidden="true"></span>
      {@render labelPrefix(label)}
      {@render primitive(current)}
    </div>
  {/if}
{/snippet}

{#snippet labelPrefix(label: string | number | null)}
  {#if typeof label === 'string'}
    <span class="json-key">"{label}"</span><span class="json-colon">: </span>
  {:else if typeof label === 'number'}
    <span class="json-index">{label}</span><span class="json-colon">: </span>
  {/if}
{/snippet}

{#snippet primitive(current: JsonPrimitive)}
  {#if typeof current === 'string'}
    <span class="json-string">"{current}"</span>
  {:else if typeof current === 'number'}
    <span class="json-number">{current}</span>
  {:else if typeof current === 'boolean'}
    <span class="json-boolean">{current}</span>
  {:else}
    <span class="json-null">null</span>
  {/if}
{/snippet}

<style>
  .json-value-tree {
    font-size: 11px;
    line-height: 1.45;
    white-space: normal;
  }

  .json-node {
    margin: 0;
  }

  .json-summary {
    display: flex;
    align-items: center;
    gap: 0.2rem;
    min-height: 1.2rem;
    border-radius: 0.25rem;
    cursor: pointer;
    list-style: none;
    padding: 0 0.15rem;
    user-select: none;
  }

  .json-summary:hover {
    background: color-mix(in oklab, var(--muted) 50%, transparent);
  }

  .json-summary::-webkit-details-marker {
    display: none;
  }

  .json-caret-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 0.75rem;
    align-self: center;
  }

  .json-caret {
    width: 0;
    height: 0;
    border-left: 3px solid transparent;
    border-right: 3px solid transparent;
    border-top: 4.5px solid var(--muted-foreground);
    opacity: 0.75;
    transform: rotate(-90deg);
    transition: transform 120ms ease;
  }

  details[open] > .json-summary .json-caret {
    transform: rotate(0deg);
  }

  .json-children {
    margin-left: 0.4rem;
    padding-left: 0.65rem;
    border-left: 1px solid color-mix(in oklab, var(--border) 68%, transparent);
  }

  .json-row {
    display: flex;
    align-items: baseline;
    gap: 0.2rem;
    min-height: 1.2rem;
    padding: 0 0.15rem;
  }

  .json-close {
    color: var(--muted-foreground);
  }

  .json-key {
    color: light-dark(#075985, #7dd3fc);
    font-weight: 500;
  }

  .json-index,
  .json-count {
    color: var(--muted-foreground);
    font-style: italic;
  }

  .json-count {
    color: var(--muted-foreground);
    font-size: 10px;
  }

  .json-colon,
  .json-bracket {
    color: var(--muted-foreground);
  }

  .json-string,
  .json-text {
    color: light-dark(#c2410c, #fb923c);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .json-number {
    color: light-dark(#7c3aed, #a78bfa);
  }

  .json-boolean {
    color: light-dark(#2563eb, #60a5fa);
  }

  .json-null,
  .json-empty {
    color: var(--muted-foreground);
    font-style: italic;
  }
</style>
