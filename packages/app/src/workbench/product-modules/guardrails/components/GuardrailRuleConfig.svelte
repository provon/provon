<script lang="ts">
  import { Input } from '$lib/components/ui/input';
  import { Switch } from '$lib/components/ui/switch';
  import { Segmented } from '$lib/components/ui/segmented';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import GuardrailField from './GuardrailField.svelte';
  import GuardrailChoiceChips from './GuardrailChoiceChips.svelte';
  import ToolCallDenylistEditor from './ToolCallDenylistEditor.svelte';
  import SemanticPolicyEditor from './SemanticPolicyEditor.svelte';
  import TagInput from '../../rules/controls/TagInput.svelte';
  import NumberStepper from '../../rules/controls/NumberStepper.svelte';
  import QuotaPresetInput from '../../rules/controls/QuotaPresetInput.svelte';
  import ThresholdSlider from '../../rules/controls/ThresholdSlider.svelte';
  import { joinCommaTags, parseTagList } from '../../rules/controls/tag-input';
  import type { GuardrailAction, GuardrailRuleDef, ParamField } from '../guardrail-rules';
  import {
    ruleActionChoices,
    type RuleState,
    type ToolCallDenylistRuleDraft,
  } from '../guardrail-rule-state';
  import type { SemanticPolicyDraft } from '../semantic-guardrail-params';

  /**
   * Expanded configuration for one guardrail rule: a labelled control grid
   * (two columns, three on wide screens) instead of one wrapping row. Long
   * editors — category chips, deny conditions, semantic policies — span the
   * full width because they are lists, not settings.
   */
  let {
    rule,
    state,
    modelOptions,
    denylist,
    semantic,
    onSave,
    onDraftInput,
  }: {
    rule: GuardrailRuleDef;
    state: RuleState;
    modelOptions: GatewayModelOption[];
    denylist: {
      drafts: ToolCallDenylistRuleDraft[];
      add: () => void;
      remove: (index: number) => void;
      setOperator: (draft: ToolCallDenylistRuleDraft, value: string | undefined) => void;
    };
    semantic: {
      drafts: SemanticPolicyDraft[];
      duplicateIds: Set<string>;
      add: () => void;
      remove: (index: number) => void;
    };
    /** Commit (blur / discrete change): persist immediately. */
    onSave: () => void;
    /** Continuous text input: mark dirty and debounce a commit. */
    onDraftInput?: () => void;
  } = $props();

  const FULL_WIDTH = 'sm:col-span-2 xl:col-span-3';

  function setChoice(key: string, value: string): void {
    state.params[key] = value;
    onSave();
  }

  function selectedList(field: GuardrailRuleDef['params'][number]): string[] {
    const value = state.params[field.key];
    if (Array.isArray(value)) return value;
    return String(value ?? field.default)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  function numericValue(field: ParamField): number {
    const value = state.params[field.key];
    return typeof value === 'number' && Number.isFinite(value) ? value : Number(field.default);
  }

  /** Continuous numeric edit (slider drag / typing): mark dirty + debounce. */
  function liveNumber(key: string, value: number): void {
    state.params[key] = value;
    onDraftInput?.();
  }

  /** Discrete numeric commit (tier/preset/stepper/blur): persist now. */
  function commitNumber(key: string, value: number): void {
    state.params[key] = value;
    onSave();
  }
</script>

<div class="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2 sm:px-5 xl:grid-cols-3">
  <GuardrailField label="When triggered" for={`${rule.rule}-action`}>
    <Segmented
      value={state.action}
      options={ruleActionChoices(rule)}
      ariaLabel={`${rule.label} action`}
      onValueChange={(value) => {
        state.action = value as GuardrailAction;
        onSave();
      }}
    />
  </GuardrailField>

  {#each rule.params as field (field.key)}
    {#if field.kind === 'choiceList'}
      <GuardrailField label={field.label} helper={field.helper} class={FULL_WIDTH}>
        <GuardrailChoiceChips
          selected={selectedList(field)}
          choices={field.choices ?? []}
          ariaLabel={field.label}
          onChange={(next) => {
            state.params[field.key] = next;
            onSave();
          }}
        />
      </GuardrailField>
    {:else if field.kind === 'choice'}
      <GuardrailField label={field.label} helper={field.helper}>
        <Segmented
          value={String(state.params[field.key] ?? field.default)}
          options={field.choices ?? []}
          ariaLabel={field.label}
          onValueChange={(value) => setChoice(field.key, value)}
        />
      </GuardrailField>
    {:else if field.kind === 'boolean'}
      <GuardrailField label={field.label} helper={field.helper}>
        <div class="flex h-8 items-center">
          <Switch
            checked={state.params[field.key] !== false}
            size="sm"
            aria-label={field.label}
            onCheckedChange={(checked) => {
              state.params[field.key] = checked;
              onSave();
            }}
          />
        </div>
      </GuardrailField>
    {:else if field.kind === 'gatewayModel'}
      <GuardrailField label={field.label} for={`${rule.rule}-${field.key}`} helper={field.helper}>
        <ModelSelect
          id={`${rule.rule}-${field.key}`}
          value={String(state.params[field.key] ?? '')}
          options={modelOptions}
          placeholder="Default decision model"
          onValueChange={(value) => {
            state.params[field.key] = value;
            onSave();
          }}
        />
      </GuardrailField>
    {:else if field.kind === 'number'}
      {#if field.tiers}
        <GuardrailField label={field.label} helper={field.helper}>
          <Segmented
            value={String(numericValue(field))}
            options={(field.tiers ?? []).map((tier) => ({
              value: String(tier.value),
              label: tier.label,
              description: tier.description,
            }))}
            ariaLabel={field.label}
            onValueChange={(value) => commitNumber(field.key, Number(value))}
          />
        </GuardrailField>
      {:else if field.slider}
        <GuardrailField label={field.label} helper={field.helper}>
          <ThresholdSlider
            value={numericValue(field)}
            min={field.slider.min}
            max={field.slider.max}
            step={field.slider.step}
            lowLabel={field.slider.lowLabel}
            highLabel={field.slider.highLabel}
            formatValue={field.slider.percent ? (value) => `${Math.round(value)}%` : undefined}
            ariaLabel={field.label}
            onLive={(value) => liveNumber(field.key, value)}
          />
        </GuardrailField>
      {:else if field.presets}
        <GuardrailField label={field.label} for={`${rule.rule}-${field.key}`} helper={field.helper}>
          <QuotaPresetInput
            id={`${rule.rule}-${field.key}`}
            value={numericValue(field)}
            presets={field.presets}
            suffix={field.suffix}
            min={field.min ?? 1}
            ariaLabel={field.label}
            onLive={(value) => liveNumber(field.key, value)}
            onCommit={(value) => commitNumber(field.key, value)}
          />
        </GuardrailField>
      {:else if field.stepper}
        <GuardrailField label={field.label} for={`${rule.rule}-${field.key}`} helper={field.helper}>
          <div class="flex items-center gap-1.5">
            <NumberStepper
              id={`${rule.rule}-${field.key}`}
              value={numericValue(field)}
              min={field.stepper.min ?? field.min ?? 1}
              max={field.stepper.max ?? Number.MAX_SAFE_INTEGER}
              step={field.stepper.step ?? 1}
              ariaLabel={field.label}
              onLive={(value) => liveNumber(field.key, value)}
              onCommit={(value) => commitNumber(field.key, value)}
            />
            {#if field.suffix}
              <span class="text-caption text-muted-foreground">{field.suffix}</span>
            {/if}
          </div>
        </GuardrailField>
      {:else}
        <GuardrailField label={field.label} for={`${rule.rule}-${field.key}`} helper={field.helper}>
          <div class="flex items-center gap-1.5">
            <Input
              id={`${rule.rule}-${field.key}`}
              type="number"
              min={field.min}
              bind:value={state.params[field.key]}
              oninput={() => onDraftInput?.()}
              onchange={() => onSave()}
              class="h-8 w-24 text-label shadow-none"
            />
            {#if field.suffix}
              <span class="text-caption text-muted-foreground">{field.suffix}</span>
            {/if}
          </div>
        </GuardrailField>
      {/if}
    {:else if field.kind === 'stringList'}
      <GuardrailField
        label={field.label}
        for={`${rule.rule}-${field.key}`}
        helper={field.helper}
        class={FULL_WIDTH}
      >
        <TagInput
          id={`${rule.rule}-${field.key}`}
          ariaLabel={field.label}
          placeholder={field.placeholder ?? 'Type a term and press Enter'}
          value={parseTagList(String(state.params[field.key] ?? field.default))}
          onChange={(tags) => {
            state.params[field.key] = joinCommaTags(tags);
            onSave();
          }}
        />
      </GuardrailField>
    {:else if field.kind === 'toolCallDenylistRules'}
      <GuardrailField label={field.label} helper={field.helper} class={FULL_WIDTH}>
        <ToolCallDenylistEditor
          ruleId={rule.rule}
          drafts={denylist.drafts}
          onAdd={denylist.add}
          onRemove={denylist.remove}
          onOperatorChange={denylist.setOperator}
          onSave={onSave}
        />
      </GuardrailField>
    {/if}
  {/each}

  {#if rule.rule === 'semantic'}
    <GuardrailField label="Policies" class={FULL_WIDTH}>
      <SemanticPolicyEditor
        drafts={semantic.drafts}
        duplicateIds={semantic.duplicateIds}
        {modelOptions}
        onAdd={semantic.add}
        onRemove={semantic.remove}
        onSave={onSave}
      />
    </GuardrailField>
  {/if}
</div>
