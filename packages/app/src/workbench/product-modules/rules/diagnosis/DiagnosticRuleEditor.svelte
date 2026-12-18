<script lang="ts">
  import { Label } from '$lib/components/ui/label';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import { FINDING_SEVERITIES, type FindingSeverity } from '@provon/diagnostics/types';
  import { findingTypeDescriptor } from '@provon/diagnostics/taxonomy/finding-types';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import TagInput from '../controls/TagInput.svelte';
  import ThresholdSlider from '../controls/ThresholdSlider.svelte';
  import { formatPercent, roundUnitRatio } from '../controls/number-control';
  import { joinLineTags } from '../controls/tag-input';
  import {
    draftKeywords,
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
    onDraftChange,
  }: {
    rule: DiagnosticRule;
    editor: RuleEditorState;
    modelOptions: GatewayModelOption[];
    saving?: boolean;
    onDraftChange?: () => void;
  } = $props();

  const draft = $derived(editor.draft);
  const errors = $derived(validateRuleConfigDraft(draft));
  const modelError = $derived(errors.reviewModel ?? null);
  const hasReadyModel = $derived(modelOptions.some((option) => option.status === 'ready'));
  const keywordTags = $derived(draftKeywords(draft));

  function unitThreshold(value: string | number | null, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
  }

  function handleKeywordsChange(tags: string[]): void {
    draft.keywordsText = joinLineTags(tags);
    onDraftChange?.();
  }

  function handleConfidenceChange(value: number): void {
    draft.minDiagnosticConfidence = String(roundUnitRatio(value));
    onDraftChange?.();
  }

  function handleSignalScoreChange(value: number): void {
    draft.minSignalScore = String(roundUnitRatio(value));
    onDraftChange?.();
  }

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
    onDraftChange?.();
  }

  function handleSignalSeverity(kind: string, severity: FindingSeverity | 'default'): void {
    draft.signalOverrides = withSignalSeverity(
      draft.signalOverrides,
      kind,
      severity === 'default' ? undefined : severity,
    );
    onDraftChange?.();
  }

  function handleDefaultModelToggle(useDefault: boolean): void {
    draft.useDefaultModel = useDefault;
    onDraftChange?.();
  }
</script>

<form
  id="rule-config-{rule.id}"
  class="grid gap-4 rounded-xl bg-muted/40 p-4"
  onsubmit={(event) => event.preventDefault()}
>
  <div class="space-y-1.5">
    <Label for="rule-keywords-{rule.id}" class="text-caption font-medium text-foreground">
      Keywords
    </Label>
    <TagInput
      id="rule-keywords-{rule.id}"
      ariaLabel="Keywords to scope this rule"
      placeholder="timeout, payment failed — press Enter"
      value={keywordTags}
      disabled={saving}
      onChange={handleKeywordsChange}
    />
    <p id="rule-keywords-hint-{rule.id}" class="text-micro text-muted-foreground">
      Press Enter or comma to add a keyword · empty matches every conversation. Changes save automatically.
    </p>
  </div>

  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-3">
    <div class="space-y-1.5">
      <Label for="rule-confidence-{rule.id}" class="text-caption font-medium text-foreground">
        Publication confidence
      </Label>
      <ThresholdSlider
        id="rule-confidence-{rule.id}"
        ariaLabel="Publication confidence threshold"
        value={unitThreshold(draft.minDiagnosticConfidence, 0.5)}
        min={0}
        max={1}
        step={0.05}
        disabled={saving}
        formatValue={formatPercent}
        lowLabel="More findings"
        highLabel="Higher confidence"
        onLive={handleConfidenceChange}
      />
      {#if errors.minDiagnosticConfidence}
        <p class="text-micro leading-tight text-destructive">{errors.minDiagnosticConfidence}</p>
      {/if}
    </div>
    <div class="space-y-1.5">
      <Label for="rule-score-{rule.id}" class="text-caption font-medium text-foreground">
        Minimum signal score
      </Label>
      <ThresholdSlider
        id="rule-score-{rule.id}"
        ariaLabel="Minimum signal score threshold"
        value={unitThreshold(draft.minSignalScore, 0.25)}
        min={0}
        max={1}
        step={0.05}
        disabled={saving}
        formatValue={formatPercent}
        lowLabel="More signals"
        highLabel="Fewer signals"
        onLive={handleSignalScoreChange}
      />
      {#if errors.minSignalScore}
        <p class="text-micro leading-tight text-destructive">{errors.minSignalScore}</p>
      {/if}
    </div>
  </div>

  <div class="space-y-2 rounded-lg bg-card p-3">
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
        onValueChange={() => onDraftChange?.()}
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
    <div class="space-y-0.5 rounded-lg bg-card p-1">
      {#each rule.categoryKeys as kind (kind)}
        {@const severity = draft.signalOverrides[kind]?.severity ?? 'default'}
        <div
          class="flex items-center gap-2 rounded-md px-2.5 py-1.5 transition-colors hover:bg-muted/60"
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
