<script lang="ts">
  import { Label } from '$lib/components/ui/label';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { MAX_FOCUS_POINTS, type MemoryRule } from '@provon/memory';
  import TagInput from '../controls/TagInput.svelte';
  import { validateMemoryDraft, type MemoryRuleDraft } from './memory-rule-draft';

  /**
   * Body of the single Memory extraction RuleCard. Fully controlled: the
   * memory controller owns the draft, debounced persistence and save state,
   * mirroring DiagnosticRuleEditor. The card chrome (title, switch, save foot)
   * is provided by the shared RuleCard in RulesWorkspace.
   */
  let {
    rule,
    draft,
    modelOptions,
    saving = false,
    onFocusPointsChange,
    onScreeningModelChange,
    onExtractionModelChange,
  }: {
    rule: MemoryRule;
    draft: MemoryRuleDraft;
    modelOptions: GatewayModelOption[];
    saving?: boolean;
    onFocusPointsChange: (focusPoints: string[]) => void;
    onScreeningModelChange: (value: string) => void;
    onExtractionModelChange: (value: string) => void;
  } = $props();

  const focusError = $derived(validateMemoryDraft(draft));
</script>

<form class="grid gap-4 rounded-xl bg-muted/40 p-4" onsubmit={(event) => event.preventDefault()}>
  <p class="text-caption leading-relaxed text-muted-foreground">{rule.description}</p>

  <div class="space-y-1.5">
    <Label for="memory-focus-points" class="text-caption font-medium text-foreground">
      Focus points ({draft.focusPoints.length}/{MAX_FOCUS_POINTS})
    </Label>
    <TagInput
      id="memory-focus-points"
      ariaLabel="Memory focus points"
      placeholder="Type a focus and press Enter"
      value={draft.focusPoints}
      disabled={saving}
      onChange={onFocusPointsChange}
    />
    <p class="text-micro leading-relaxed text-muted-foreground">
      Conventions, preferences, decisions, environment and workflows. Paste a list separated by
      commas or new lines. Changes save automatically.
    </p>
    {#if focusError}
      <p class="text-micro leading-tight text-destructive">{focusError}</p>
    {/if}
  </div>

  <div class="grid gap-3 sm:grid-cols-2">
    <div class="space-y-2 rounded-lg bg-card p-3">
      <Label for="memory-screening-model" class="text-caption font-medium text-foreground">
        Screening model
      </Label>
      <ModelSelect
        id="memory-screening-model"
        bind:value={draft.screeningModel}
        options={modelOptions}
        disabled={saving}
        onValueChange={() => onScreeningModelChange(draft.screeningModel)}
      />
      <p class="text-micro leading-relaxed text-muted-foreground">
        Pick a cheap/fast model to lower screening cost; the screen uses a short excerpt and a small
        output budget.
      </p>
    </div>

    <div class="space-y-2 rounded-lg bg-card p-3">
      <Label for="memory-extraction-model" class="text-caption font-medium text-foreground">
        Extraction model
      </Label>
      <ModelSelect
        id="memory-extraction-model"
        bind:value={draft.extractionModel}
        options={modelOptions}
        disabled={saving}
        onValueChange={() => onExtractionModelChange(draft.extractionModel)}
      />
      <p class="text-micro leading-relaxed text-muted-foreground">
        The extractor turns relevant conversations into durable, cited memories.
      </p>
    </div>
  </div>
</form>
