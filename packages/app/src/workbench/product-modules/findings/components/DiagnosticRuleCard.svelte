<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import { Textarea } from '$lib/components/ui/textarea';
  import { cn } from '$lib/utils';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import { FINDING_SEVERITIES, type FindingSeverity } from '@provon/diagnostics/types';
  import History from '@lucide/svelte/icons/history';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import { iconForDiagnosticRule } from './finding-stage-icons';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { untrack } from 'svelte';
  import {
    createRuleConfigDraft,
    draftToConfiguration,
    isRuleConfigDraftDirty,
    validateRuleConfigDraft,
    withSignalEnabled,
    withSignalSeverity,
    type RuleConfigDraft,
  } from './rule-config-draft';

  let {
    rule,
    modelOptions,
    onToggleEnabled,
    onSave,
    onBackfill,
  }: {
    rule: DiagnosticRule;
    modelOptions: GatewayModelOption[];
    onToggleEnabled: (rule: DiagnosticRule, enabled: boolean) => Promise<void>;
    onSave: (
      rule: DiagnosticRule,
      configuration: ReturnType<typeof draftToConfiguration>,
    ) => Promise<DiagnosticRule | null>;
    onBackfill: (rule: DiagnosticRule) => void;
  } = $props();

  let draft = $state<RuleConfigDraft>(untrack(() => createRuleConfigDraft(rule)));
  let saving = $state(false);
  let toggling = $state(false);

  const enabled = $derived(rule.status === 'enabled');
  const errors = $derived(validateRuleConfigDraft(draft));
  const hasErrors = $derived(Object.keys(errors).length > 0);
  const dirty = $derived(isRuleConfigDraftDirty(rule, draft));
  const canSave = $derived(dirty && !hasErrors && !saving);
  const hasReadyModel = $derived(modelOptions.some((option) => option.status === 'ready'));

  const RuleIcon = $derived(iconForDiagnosticRule(rule.key));
  const keywordSummary = $derived(
    rule.configuration.keywords.length === 0
      ? 'All conversations'
      : `${rule.configuration.keywords.length} keyword${rule.configuration.keywords.length === 1 ? '' : 's'}`,
  );
  const confidencePercent = $derived(
    `${Math.round(rule.configuration.minDiagnosticConfidence * 100)}%`,
  );

  function signalLabel(kind: string): string {
    return kind
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  async function handleToggle(checked: boolean): Promise<void> {
    if (toggling) return;
    toggling = true;
    try {
      await onToggleEnabled(rule, checked);
    } finally {
      toggling = false;
    }
  }

  async function handleSave(): Promise<void> {
    if (!canSave) return;
    saving = true;
    const updated = await onSave(rule, draftToConfiguration(rule, draft));
    saving = false;
    if (updated) draft = createRuleConfigDraft(updated);
  }

  function handleReset(): void {
    draft = createRuleConfigDraft(rule);
  }

  function handleSignalEnabled(kind: string, checked: boolean): void {
    draft.signalOverrides = withSignalEnabled(draft.signalOverrides, kind, checked);
  }

  function handleSignalSeverity(kind: string, severity: FindingSeverity | 'default'): void {
    draft.signalOverrides = withSignalSeverity(
      draft.signalOverrides,
      kind,
      severity === 'default' ? undefined : severity,
    );
  }
</script>

<article
  class={cn(
    'overflow-hidden rounded-xl border bg-card transition-colors',
    enabled ? 'border-border' : 'border-border/70',
  )}
>
  <header class="flex items-center gap-3 px-4 pb-4 pt-4">
    <span
      class={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground',
        enabled ? 'bg-muted' : 'bg-muted/60',
      )}
    >
      <RuleIcon class="size-[18px]" />
    </span>
    <div class="min-w-0 flex-1">
      <h3 class="truncate text-body font-medium leading-5 text-foreground">{rule.name}</h3>
      <p class="mt-0.5 truncate text-micro text-muted-foreground" title={rule.description}>
        {keywordSummary} · ≥ {confidencePercent} confidence
      </p>
    </div>
    <Switch
      checked={enabled}
      disabled={toggling}
      onCheckedChange={(checked) => void handleToggle(Boolean(checked))}
      aria-label="{enabled ? 'Disable' : 'Enable'} {rule.name}"
    />
  </header>

  <form
    class="grid gap-4 px-4 pb-4"
    onsubmit={(event) => {
      event.preventDefault();
      void handleSave();
    }}
  >
    <div class="space-y-1.5">
      <Label for="rule-keywords-{rule.id}" class="text-caption font-medium text-foreground">
        Keywords
      </Label>
      <Textarea
        id="rule-keywords-{rule.id}"
        bind:value={draft.keywordsText}
        rows={2}
        aria-describedby="rule-keywords-hint-{rule.id}"
        class="min-h-16 resize-y text-label leading-relaxed"
        placeholder={'timeout\npayment failed'}
      />
      <p id="rule-keywords-hint-{rule.id}" class="text-micro text-muted-foreground">
        One keyword per line · empty matches every conversation.
      </p>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <div class="space-y-1.5">
        <Label for="rule-confidence-{rule.id}" class="text-caption font-medium text-foreground">
          Publication confidence
        </Label>
        <Input
          id="rule-confidence-{rule.id}"
          bind:value={draft.minDiagnosticConfidence}
          type="number"
          min="0"
          max="1"
          step="0.05"
          inputmode="decimal"
          aria-invalid={Boolean(errors.minDiagnosticConfidence)}
          class={cn(
            'h-8 w-full text-label tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
            errors.minDiagnosticConfidence && 'border-destructive focus-visible:ring-destructive/30',
          )}
        />
        {#if errors.minDiagnosticConfidence}
          <p class="text-micro leading-tight text-destructive">{errors.minDiagnosticConfidence}</p>
        {/if}
      </div>
      <div class="space-y-1.5">
        <Label for="rule-score-{rule.id}" class="text-caption font-medium text-foreground">
          Minimum signal score
        </Label>
        <Input
          id="rule-score-{rule.id}"
          bind:value={draft.minSignalScore}
          type="number"
          min="0"
          max="1"
          step="0.05"
          inputmode="decimal"
          aria-invalid={Boolean(errors.minSignalScore)}
          class={cn(
            'h-8 w-full text-label tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
            errors.minSignalScore && 'border-destructive focus-visible:ring-destructive/30',
          )}
        />
        {#if errors.minSignalScore}
          <p class="text-micro leading-tight text-destructive">{errors.minSignalScore}</p>
        {/if}
      </div>
    </div>

    <div class="space-y-2 rounded-lg bg-muted/40 p-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-caption font-medium text-foreground">Model review</span>
        <span class="flex items-center gap-2 text-micro text-muted-foreground">
          Use deployment default
          <Switch
            checked={draft.useDefaultModel}
            onCheckedChange={(checked) => (draft.useDefaultModel = Boolean(checked))}
            aria-label="Use deployment default review model"
          />
        </span>
      </div>
      {#if !draft.useDefaultModel}
        <ModelSelect
          id="rule-model-{rule.id}"
          bind:value={draft.reviewModel}
          options={modelOptions}
        />
        {#if !hasReadyModel}
          <p class="text-micro text-warning">
            Model review is unavailable. Deterministic findings still run.
          </p>
        {/if}
      {/if}
    </div>

    <div class="space-y-1.5">
      <span class="text-caption font-medium text-foreground">Signal overrides</span>
      <div class="space-y-0.5 rounded-lg bg-muted/30 p-1">
        {#each rule.categoryKeys as kind (kind)}
          {@const severity = draft.signalOverrides[kind]?.severity ?? 'default'}
          <div
            class="flex items-center gap-2 rounded-md px-2.5 py-1.5 transition-colors hover:bg-card"
          >
            <Switch
              checked={draft.signalOverrides[kind]?.enabled !== false}
              onCheckedChange={(checked) => handleSignalEnabled(kind, Boolean(checked))}
              aria-label="Toggle {signalLabel(kind)}"
              class="size-4 [&_span]:size-3"
            />
            <span class="min-w-0 flex-1 truncate text-caption text-foreground">
              {signalLabel(kind)}
            </span>
            <Select.Root
              type="single"
              value={severity}
              onValueChange={(value: string) =>
                handleSignalSeverity(kind, value as FindingSeverity | 'default')
              }
              disabled={draft.signalOverrides[kind]?.enabled === false}
            >
              <Select.Trigger
                class="h-7 w-28 justify-between text-micro"
                disabled={draft.signalOverrides[kind]?.enabled === false}
                aria-label="Severity for {signalLabel(kind)}"
              >
                {severity.charAt(0).toUpperCase() + severity.slice(1)}
              </Select.Trigger>
              <Select.Content class="rounded-md border-border">
                <Select.Item value="default" class="text-caption">Default</Select.Item>
                {#each FINDING_SEVERITIES as severityOption}
                  <Select.Item value={severityOption} class="text-caption">
                    {severityOption.charAt(0).toUpperCase() + severityOption.slice(1)}
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </div>
        {/each}
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
      <div class="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-8 gap-1.5 text-caption shadow-none"
          disabled={!enabled}
          title={enabled ? undefined : 'Enable the rule to scan past conversations.'}
          onclick={() => onBackfill(rule)}
        >
          <History class="size-3.5" />
          Historical scan
        </Button>
        {#if dirty}
          <span class="flex items-center gap-1.5 text-micro text-warning" aria-live="polite">
            <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
            Unsaved
          </span>
        {/if}
      </div>
      <div class="flex items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-8 text-label"
          disabled={!dirty || saving}
          onclick={handleReset}
        >
          Reset
        </Button>
        <Button
          type="submit"
          size="sm"
          class="h-8 min-w-[88px] text-label"
          disabled={!canSave}
        >
          {#if saving}
            <LoaderCircle class="size-3.5 animate-spin" />
          {/if}
          {saving ? 'Saving' : 'Save'}
        </Button>
      </div>
    </div>
  </form>
</article>
