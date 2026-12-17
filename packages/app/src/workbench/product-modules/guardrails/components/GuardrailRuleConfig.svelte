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
  import type { GuardrailAction, GuardrailRuleDef } from '../guardrail-rules';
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
    {:else if field.kind === 'stringList'}
      <GuardrailField
        label={field.label}
        for={`${rule.rule}-${field.key}`}
        helper={field.helper}
        class={FULL_WIDTH}
      >
        <Input
          id={`${rule.rule}-${field.key}`}
          value={String(state.params[field.key] ?? field.default)}
          placeholder={field.placeholder}
          oninput={(event) => {
            state.params[field.key] = event.currentTarget.value;
            onDraftInput?.();
          }}
          onchange={() => onSave()}
          class="h-8 text-label shadow-none"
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
