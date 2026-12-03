<script lang="ts">
  import * as Sheet from '$lib/components/ui/sheet';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import type {
    GuardrailGroup,
    GuardrailGroupMeta,
    GuardrailRuleDef,
    GuardrailRuleId,
  } from '../guardrail-rules';
  import Check from '@lucide/svelte/icons/check';

  let {
    open,
    groups,
    configured,
    onSelect,
    onClose,
  }: {
    open: boolean;
    groups: Array<{ group: GuardrailGroup; meta: GuardrailGroupMeta; rules: GuardrailRuleDef[] }>;
    configured: ReadonlySet<GuardrailRuleId>;
    onSelect: (rule: GuardrailRuleDef) => void;
    onClose: () => void;
  } = $props();

  let query = $state('');

  const filteredGroups = $derived(
    groups
      .map((group) => ({
        ...group,
        rules: group.rules.filter((rule) => {
          const term = query.trim().toLowerCase();
          if (!term) return true;
          return (
            rule.label.toLowerCase().includes(term) ||
            rule.summary.toLowerCase().includes(term) ||
            group.meta.label.toLowerCase().includes(term)
          );
        }),
      }))
      .filter((group) => group.rules.length > 0),
  );
</script>

<Sheet.Root {open} onOpenChange={(next) => { if (!next) onClose(); }}>
  <Sheet.Content side="right" class="w-full gap-0 p-0 sm:max-w-[420px]">
    <Sheet.Header class="px-5 pb-1 pt-5">
      <Sheet.Title class="text-title-lg font-medium">Add guardrail</Sheet.Title>
    </Sheet.Header>

    <div class="px-4 pb-3 pt-2">
      <SearchInput bind:value={query} autofocus placeholder="Search rules" />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {#each filteredGroups as group (group.group)}
        <section class="mt-3 first:mt-1">
          <h3 class="px-2.5 pb-1.5 text-subhead font-medium">{group.meta.label}</h3>
          <div class="grid gap-1">
            {#each group.rules as rule (rule.rule)}
              {@const Icon = rule.icon}
              {@const isConfigured = configured.has(rule.rule)}
              <button
                type="button"
                class="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                onclick={() => onSelect(rule)}
              >
                <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon class="size-4" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-body font-medium">{rule.label}</span>
                  <span class="mt-0.5 block truncate text-label text-muted-foreground">
                    {rule.summary}
                  </span>
                </span>
                {#if isConfigured}
                  <Check class="size-4 shrink-0 text-muted-foreground" aria-label="Already added" />
                {/if}
              </button>
            {/each}
          </div>
        </section>
      {/each}

      {#if filteredGroups.length === 0}
        <p class="px-3 py-8 text-center text-label text-muted-foreground">No rules match.</p>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>
