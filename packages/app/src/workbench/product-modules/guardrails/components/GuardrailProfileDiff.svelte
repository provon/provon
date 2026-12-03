<script lang="ts">
  import type { GuardrailProfileDiff } from '../guardrail-profile';
  import { guardrailRules } from '../guardrail-rules';
  import { ruleActionLabel } from '../guardrail-rule-state';
  import type { GuardrailProfileEntry } from '@provon/guardrails/profile';

  let { diff }: { diff: GuardrailProfileDiff } = $props();

  const rulesById = new Map(guardrailRules.map((rule) => [rule.rule, rule]));

  function ruleLabel(entry: GuardrailProfileEntry): string {
    return rulesById.get(entry.rule)?.label ?? entry.rule;
  }

  function actionLabel(entry: GuardrailProfileEntry): string {
    const rule = rulesById.get(entry.rule);
    return rule ? ruleActionLabel(rule, entry.action) : entry.action;
  }
</script>

<div class="space-y-5">
  {#if diff.modeChanged}
    <p class="text-label">
      Mode changes to <span class="font-medium capitalize">{diff.afterMode}</span>.
    </p>
  {/if}

  {#if diff.parallelChecksChanged}
    <p class="text-label">Parallel checks setting changes.</p>
  {/if}

  {#if diff.added.length > 0}
    <section class="space-y-1">
      <h4 class="text-body font-medium">Added</h4>
      {#each diff.added as entry (entry.rule)}
        <div class="flex items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2">
          <span class="min-w-0 truncate text-label">{ruleLabel(entry)}</span>
          <span class="shrink-0 text-caption text-muted-foreground">{actionLabel(entry)}</span>
        </div>
      {/each}
    </section>
  {/if}

  {#if diff.updated.length > 0}
    <section class="space-y-1">
      <h4 class="text-body font-medium">Updated</h4>
      {#each diff.updated as change (change.rule)}
        <div class="rounded-lg bg-warning/5 px-3 py-2">
          <div class="flex items-center justify-between gap-3">
            <span class="min-w-0 truncate text-label">{ruleLabel(change.after)}</span>
            <span class="shrink-0 text-caption text-muted-foreground">
              {change.after.enabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>
          <p class="mt-1 text-caption text-muted-foreground">
            {#if change.actionChanged}
              Action {actionLabel(change.before)} → {actionLabel(change.after)}
            {:else}
              {change.enabledChanged ? 'Enablement changed' : 'Configuration changed'}
            {/if}
            {#if change.changedParamKeys.length > 0}
              · {change.changedParamKeys.join(', ')}
            {/if}
          </p>
        </div>
      {/each}
    </section>
  {/if}

  {#if diff.removed.length > 0}
    <section class="space-y-1">
      <h4 class="text-body font-medium text-destructive">Removed</h4>
      {#each diff.removed as entry (entry.rule)}
        <div class="flex items-center justify-between gap-3 rounded-lg bg-destructive/5 px-3 py-2">
          <span class="min-w-0 truncate text-label">{ruleLabel(entry)}</span>
          <span class="shrink-0 text-caption text-muted-foreground">{actionLabel(entry)}</span>
        </div>
      {/each}
    </section>
  {/if}

  {#if diff.unchanged.length > 0 && diff.added.length === 0 && diff.updated.length === 0 && diff.removed.length === 0 && !diff.modeChanged && !diff.parallelChecksChanged}
    <p class="text-label text-muted-foreground">The configuration is already identical.</p>
  {:else if diff.unchanged.length > 0}
    <p class="text-caption text-muted-foreground">{diff.unchanged.length} unchanged</p>
  {/if}
</div>
