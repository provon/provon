<script lang="ts">
  import type { Snippet } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import NewProjectPreview from './NewProjectPreview.svelte';

  let {
    name = $bindable(''),
    description = $bindable(''),
    organizationName = null,
    previewMeta = '',
    disabled = false,
    autofocus = false,
    inputClass = 'h-10',
    showDescription = true,
    idPrefix = 'new-project',
    children,
  }: {
    name?: string;
    description?: string;
    organizationName?: string | null;
    previewMeta?: string;
    disabled?: boolean;
    autofocus?: boolean;
    inputClass?: string;
    showDescription?: boolean;
    idPrefix?: string;
    children?: Snippet;
  } = $props();

  let nameInput = $state<HTMLInputElement | null>(null);
  let descriptionOpen = $state(false);
  const descriptionVisible = $derived(descriptionOpen || description.trim().length > 0);

  $effect(() => {
    if (autofocus) nameInput?.focus();
  });
</script>

<div class="space-y-2">
  <Label for={`${idPrefix}-name`} class="text-title font-medium">Project name</Label>
  <Input
    id={`${idPrefix}-name`}
    bind:ref={nameInput}
    bind:value={name}
    placeholder="my-project"
    autocomplete="off"
    required
    {disabled}
    class={inputClass}
  />
</div>

<NewProjectPreview {name} {organizationName} meta={previewMeta} />

<div class="space-y-3">
  <p class="text-label font-medium text-muted-foreground">Options</p>
  {@render children?.()}
  {#if showDescription}
    {#if descriptionVisible}
      <div class="space-y-2">
        <Label for={`${idPrefix}-description`} class="text-title font-medium">Description</Label>
        <Input
          id={`${idPrefix}-description`}
          bind:value={description}
          placeholder="What this project is for"
          {disabled}
          class={inputClass}
          onkeydown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </div>
    {:else}
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-label font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
        {disabled}
        onclick={() => (descriptionOpen = true)}
      >
        <Plus class="size-3.5" aria-hidden="true" />
        Add description
      </button>
    {/if}
  {/if}
</div>
