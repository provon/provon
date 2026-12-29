<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import Check from '@lucide/svelte/icons/check';
  import Plus from '@lucide/svelte/icons/plus';
  import FileUp from '@lucide/svelte/icons/file-up';
  import {
    groupEntriesByCategory,
    selectCatalogEntries,
    RULE_FAMILY_ICONS,
    RULE_FAMILY_LABELS,
    type UnifiedRuleEntry,
  } from './rule-roster';
  import { guardrailTemplates, type GuardrailTemplate } from '../guardrails/guardrail-templates';

  let {
    open,
    entries,
    onSelect,
    onClose,
    onApplyTemplate,
    onImport,
    applyingTemplate = false,
  }: {
    open: boolean;
    entries: UnifiedRuleEntry[];
    onSelect: (entry: UnifiedRuleEntry) => void;
    onClose: () => void;
    onApplyTemplate?: (template: GuardrailTemplate) => void;
    onImport?: () => void;
    applyingTemplate?: boolean;
  } = $props();

  let query = $state('');

  const groups = $derived(groupEntriesByCategory(selectCatalogEntries(entries, 'all', query)));
  const showTemplates = $derived(query.trim().length === 0);
</script>

<Dialog.Root {open} onOpenChange={(next) => !next && onClose()}>
  <Dialog.Content
    class="z-(--z-popover) flex h-[min(620px,calc(100dvh-64px))] w-[min(520px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
  >
    <Dialog.Header class="flex-row items-center gap-3 px-5 pb-1 pt-5 pr-11">
      <Dialog.Title class="text-title-lg font-medium">Add rule</Dialog.Title>
      <Dialog.Description class="sr-only">Choose a rule to add to this project.</Dialog.Description>
    </Dialog.Header>

    <div class="px-4 pb-3 pt-2">
      <SearchInput bind:value={query} autofocus placeholder="Search rules" />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {#each groups as group (group.category.id)}
        <section class="mt-3 first:mt-1">
          <h3 class="flex items-center gap-2 px-2.5 pb-1.5 text-subhead font-medium">
            <group.category.icon class="size-4 text-muted-foreground" />
            {group.category.label}
          </h3>
          <div class="grid gap-1">
            {#each group.entries as entry (entry.uid)}
              {@const Icon = RULE_FAMILY_ICONS[entry.family]}
              <button
                type="button"
                class="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                onclick={() => onSelect(entry)}
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon class="size-4" aria-hidden="true" />
                  <span class="sr-only">{RULE_FAMILY_LABELS[entry.family]}</span>
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-body font-medium">{entry.label}</span>
                  <span class="mt-0.5 block truncate text-label text-muted-foreground">
                    {entry.summary}
                  </span>
                </span>
                {#if entry.added}
                  <Check class="size-4 shrink-0 text-muted-foreground" aria-label="Already added" />
                {:else}
                  <Plus class="size-4 shrink-0 text-muted-foreground" aria-label="Add" />
                {/if}
              </button>
            {/each}
          </div>
        </section>
      {/each}

      {#if groups.length === 0}
        <p class="px-3 py-8 text-center text-label text-muted-foreground">No rules match.</p>
      {/if}

      {#if showTemplates && guardrailTemplates.length > 0}
        <section class="mt-5 border-t border-border/60 pt-4">
          <h3 class="px-2.5 pb-1.5 text-subhead font-medium">Quick-start profiles</h3>
          <div class="grid gap-1">
            {#each guardrailTemplates as template (template.id)}
              {@const TemplateIcon = template.icon}
              <button
                type="button"
                class="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted/50 disabled:pointer-events-none disabled:opacity-50"
                disabled={applyingTemplate || !onApplyTemplate}
                onclick={() => onApplyTemplate?.(template)}
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <TemplateIcon class="size-4" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-body font-medium">{template.name}</span>
                  <span class="mt-0.5 block truncate text-label text-muted-foreground">
                    {template.summary}
                  </span>
                </span>
              </button>
            {/each}
          </div>
        </section>
      {/if}

      {#if onImport}
        <div class="mt-4 px-2.5">
          <button
            type="button"
            class="flex items-center gap-1.5 text-label text-muted-foreground transition-colors hover:text-foreground"
            onclick={onImport}
          >
            <FileUp class="size-3.5" />
            Import a guardrail profile…
          </button>
        </div>
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
