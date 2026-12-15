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
  import { findingTypeDescriptor } from '@provon/diagnostics/taxonomy/finding-types';
  import History from '@lucide/svelte/icons/history';
  import { iconForDiagnosticRule } from './finding-stage-icons';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import {
    draftKeywords,
    isRuleEditorDirty,
    validateRuleConfigDraft,
    withSignalEnabled,
    withSignalSeverity,
    type RuleEditorState,
  } from './rule-config-draft';

  let {
    rule,
    editor,
    modelOptions,
    saving = false,
    onEnabledChange,
    onBackfill,
  }: {
    rule: DiagnosticRule;
    editor: RuleEditorState;
    modelOptions: GatewayModelOption[];
    saving?: boolean;
    onEnabledChange: (enabled: boolean) => void;
    onBackfill: (rule: DiagnosticRule) => void;
  } = $props();

  const draft = $derived(editor.draft);
  const enabled = $derived(editor.enabled);
  const errors = $derived(validateRuleConfigDraft(draft));
  const modelError = $derived(errors.reviewModel ?? null);
  const dirty = $derived(isRuleEditorDirty(rule, editor));
  const hasReadyModel = $derived(modelOptions.some((option) => option.status === 'ready'));

  const RuleIcon = $derived(iconForDiagnosticRule(rule.key));
  const typeCount = $derived(rule.categoryKeys.length);
  const keywordCount = $derived(draftKeywords(draft).length);
  const scopeSummary = $derived(
    keywordCount === 0
      ? 'All conversations'
      : `${keywordCount} keyword${keywordCount === 1 ? '' : 's'}`,
  );

  function humanizeSignalKey(kind: string): string {
    return kind
      .split(/[-_]/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  function signalLabel(kind: string): string {
    try {
      return findingTypeDescriptor(kind).label;
    } catch {
      return humanizeSignalKey(kind);
    }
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

  function handleDefaultModelToggle(useDefault: boolean): void {
    draft.useDefaultModel = useDefault;
  }
</script>

<article
  class={cn(
    'overflow-hidden rounded-xl border bg-card transition-colors',
    enabled ? 'border-border' : 'border-border/70',
  )}
>
  <header class="flex items-center gap-2 px-3 py-3 sm:px-4">
    <div class="flex min-w-0 flex-1 items-center gap-3">
      <span
        class={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground',
          enabled ? 'bg-muted' : 'bg-muted/60',
        )}
      >
        <RuleIcon class="size-[18px]" />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-body font-medium leading-5 text-foreground">{rule.name}</span>
        <span class="mt-0.5 block truncate text-micro text-muted-foreground" title={rule.description}>
          {typeCount} detection type{typeCount === 1 ? '' : 's'} · {scopeSummary}
        </span>
      </span>
    </div>
    <Button
      type="button"
      variant="outline"
      size="sm"
      class="h-7 shrink-0 gap-1.5 text-caption shadow-none"
      disabled={!enabled || saving || dirty}
      title={
        dirty
          ? 'Save changes before running a historical scan.'
          : enabled
            ? 'Scan past conversations for this rule.'
            : 'Enable the rule to scan past conversations.'
      }
      onclick={() => onBackfill(rule)}
    >
      <History class="size-3.5" />
      Historical scan
    </Button>
    <Switch
      checked={enabled}
      disabled={saving}
      onCheckedChange={(checked) => onEnabledChange(Boolean(checked))}
      aria-label="{enabled ? 'Disable' : 'Enable'} {rule.name}"
    />
  </header>

  <form
    id="rule-config-{rule.id}"
    class="grid gap-4 px-4 pb-4 pt-1"
    onsubmit={(event) => event.preventDefault()}
  >
    <div class="space-y-1.5">
      <Label for="rule-keywords-{rule.id}" class="text-caption font-medium text-foreground">
        Keywords
      </Label>
      <Textarea
        id="rule-keywords-{rule.id}"
        bind:value={draft.keywordsText}
        rows={2}
        disabled={saving}
        aria-describedby="rule-keywords-hint-{rule.id}"
        class="min-h-16 resize-y text-label leading-relaxed"
        placeholder={'timeout\npayment failed'}
      />
      <p id="rule-keywords-hint-{rule.id}" class="text-micro text-muted-foreground">
        One keyword per line · empty matches every conversation. Use Save all changes to apply.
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
          disabled={saving}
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
          disabled={saving}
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
            disabled={saving}
            onCheckedChange={(checked) => handleDefaultModelToggle(Boolean(checked))}
            aria-label="Use deployment default review model"
          />
        </span>
      </div>
      {#if !draft.useDefaultModel}
        <ModelSelect
          id="rule-model-{rule.id}"
          bind:value={draft.reviewModel}
          options={modelOptions}
          disabled={saving}
        />
        {#if modelError}
          <p class="text-micro leading-tight text-destructive">{modelError}</p>
        {/if}
        {#if !hasReadyModel}
          <p class="text-micro text-warning">
            No ready review model — candidates are withheld until a model is configured.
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
              disabled={saving}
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
              disabled={saving || draft.signalOverrides[kind]?.enabled === false}
            >
              <Select.Trigger
                class="h-7 w-28 justify-between text-micro"
                disabled={saving || draft.signalOverrides[kind]?.enabled === false}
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
  </form>
</article>
