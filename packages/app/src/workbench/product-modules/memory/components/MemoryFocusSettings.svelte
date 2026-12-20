<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Label } from '$lib/components/ui/label';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import {
    MAX_FOCUS_POINTS,
    MAX_FOCUS_POINT_LENGTH,
    type MemoryRule,
    type MemoryRuleConfiguration,
  } from '@provon/memory';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';
  import Brain from '@lucide/svelte/icons/brain';
  import Loader2 from '@lucide/svelte/icons/loader-2';

  let {
    rule,
    modelOptions,
    saving = false,
    onToggleEnabled,
    onSave,
  }: {
    rule: MemoryRule;
    modelOptions: GatewayModelOption[];
    saving?: boolean;
    onToggleEnabled: (enabled: boolean) => void;
    onSave: (configuration: MemoryRuleConfiguration) => Promise<boolean> | boolean;
  } = $props();

  let focusPoints = $state<string[]>([]);
  let draft = $state('');
  let screeningModel = $state('');
  let extractionModel = $state('');
  let error = $state('');
  // True once the user edits the draft; external rule replacements (e.g. the
  // enabled-toggle PATCH round-trip) must not overwrite unsaved edits.
  let dirty = $state(false);

  function seedFromRule(): void {
    focusPoints = [...rule.configuration.focusPoints];
    screeningModel = rule.configuration.screeningModel ?? '';
    extractionModel = rule.configuration.extractionModel ?? '';
  }

  // Populate from the persisted rule on mount and after clean server round-trips.
  // While the user has unsaved edits, keep the local draft untouched.
  $effect(() => {
    if (!dirty) seedFromRule();
  });

  const enabled = $derived(rule.status === 'enabled');
  const atLimit = $derived(focusPoints.length >= MAX_FOCUS_POINTS);

  function normalize(value: string): string {
    return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  }

  function addFocus(raw?: string): void {
    const pieces = (raw ?? draft)
      .split(/[\n,]+/)
      .map(normalize)
      .filter(Boolean);
    if (pieces.length === 0) return;
    const next = [...focusPoints];
    let added = 0;
    for (const piece of pieces) {
      const value = piece.slice(0, MAX_FOCUS_POINT_LENGTH);
      if (next.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
      if (next.length >= MAX_FOCUS_POINTS) {
        error = `You can configure up to ${MAX_FOCUS_POINTS} focus points.`;
        break;
      }
      next.push(value);
      added += 1;
    }
    focusPoints = next;
    if (added > 0) dirty = true;
    draft = '';
    error = '';
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addFocus();
    }
  }

  function onPaste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text') ?? '';
    if (/[\n,]/.test(text)) {
      event.preventDefault();
      addFocus(text);
    }
  }

  function removeFocus(index: number): void {
    focusPoints = focusPoints.filter((_, i) => i !== index);
    dirty = true;
    error = '';
  }

  async function save(): Promise<void> {
    if (draft.trim()) addFocus();
    if (focusPoints.length === 0) {
      error = 'Add at least one focus point so Provon knows what to remember.';
      return;
    }
    error = '';
    const saved = await onSave({
      focusPoints,
      screeningModel: screeningModel.trim() || null,
      extractionModel: extractionModel.trim() || null,
    });
    if (saved) {
      // The controller replaced `rule` with the normalized server response;
      // adopt it and clear the dirty guard so future external updates sync.
      dirty = false;
      seedFromRule();
    }
  }
</script>

<section class="rounded-xl border border-border bg-card p-5 shadow-sm">
  <header class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex items-start gap-3">
      <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Brain class="size-5" />
      </span>
      <div>
        <h3 class="text-base font-semibold tracking-tight">{rule.name}</h3>
        <p class="mt-0.5 max-w-2xl text-caption leading-relaxed text-muted-foreground">
          Tell Provon what is worth remembering. After a conversation settles, a lightweight screening
          model checks it against these focus points; only relevant conversations call the extractor.
          Categories are assigned automatically.
        </p>
      </div>
    </div>
    <label class="flex cursor-pointer items-center gap-2 text-caption font-medium">
      <input
        type="checkbox"
        class="size-4 accent-primary"
        checked={enabled}
        disabled={saving}
        onchange={(event) => onToggleEnabled(event.currentTarget.checked)}
      />
      {enabled ? 'Enabled' : 'Disabled'}
    </label>
  </header>

  <div class="mt-5 grid gap-5">
    <div class="grid gap-2">
      <Label for="memory-focus-input">Focus points ({focusPoints.length}/{MAX_FOCUS_POINTS})</Label>
      <div class="flex flex-wrap gap-1.5 rounded-lg border border-border bg-background p-2">
        {#each focusPoints as point, index (point + index)}
          <span
            class="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 py-1 pl-3 pr-1.5 text-caption"
          >
            {point}
            <button
              type="button"
              class="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Remove focus point ${point}`}
              onclick={() => removeFocus(index)}
            >
              <X class="size-3" />
            </button>
          </span>
        {/each}
        <input
          id="memory-focus-input"
          class="min-w-40 flex-1 bg-transparent px-1.5 py-1 text-body outline-none placeholder:text-muted-foreground"
          placeholder={atLimit ? 'Limit reached' : 'Type a focus and press Enter'}
          bind:value={draft}
          disabled={atLimit || saving}
          onkeydown={onKeydown}
          onpaste={onPaste}
        />
      </div>
      <div class="flex items-center justify-between gap-3">
        <p class="text-micro text-muted-foreground">
          Add as many as you need — conventions, preferences, decisions, environment, workflows. Paste a
          list separated by commas or new lines.
        </p>
        <Button type="button" variant="outline" size="sm" onclick={() => addFocus()} disabled={atLimit || saving}>
          <Plus class="size-3.5" />
          Add
        </Button>
      </div>
      {#if error}
        <p class="text-caption text-destructive">{error}</p>
      {/if}
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="grid gap-2">
        <Label for="memory-screening-model">Screening model</Label>
        <label class="flex items-center gap-2 text-micro text-muted-foreground">
          <input
            type="checkbox"
            class="size-3.5 accent-primary"
            checked={screeningModel === ''}
            disabled={saving}
            onchange={(event) => {
              screeningModel = event.currentTarget.checked ? '' : modelOptions[0]?.value ?? '';
              dirty = true;
            }}
          />
          Automatic (project default model)
        </label>
        <p class="text-micro text-muted-foreground">
          Pick a cheap/fast model here to lower screening cost; the screen uses a short excerpt and a
          small output budget.
        </p>
        {#if screeningModel !== ''}
          <ModelSelect
            id="memory-screening-model"
            bind:value={screeningModel}
            options={modelOptions}
            disabled={saving}
            onValueChange={() => (dirty = true)}
          />
        {/if}
      </div>

      <div class="grid gap-2">
        <Label for="memory-extraction-model">Extraction model</Label>
        <label class="flex items-center gap-2 text-micro text-muted-foreground">
          <input
            type="checkbox"
            class="size-3.5 accent-primary"
            checked={extractionModel === ''}
            disabled={saving}
            onchange={(event) => {
              extractionModel = event.currentTarget.checked ? '' : modelOptions[0]?.value ?? '';
              dirty = true;
            }}
          />
          Automatic (project default decision model)
        </label>
        {#if extractionModel !== ''}
          <ModelSelect
            id="memory-extraction-model"
            bind:value={extractionModel}
            options={modelOptions}
            disabled={saving}
            onValueChange={() => (dirty = true)}
          />
        {/if}
      </div>
    </div>

    <div class="flex justify-end">
      <Button onclick={save} disabled={saving}>
        {#if saving}
          <Loader2 class="size-4 animate-spin" />
          Saving…
        {:else}
          Save focus
        {/if}
      </Button>
    </div>
  </div>
</section>
