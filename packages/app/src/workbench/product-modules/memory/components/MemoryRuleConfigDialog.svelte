<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
  } from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import { MEMORY_KINDS, MEMORY_KIND_LABELS, type MemoryKind, type MemoryRule, type MemoryRuleConfiguration } from '@provon/memory';

  interface Draft {
    minConfidence: number;
    maxMemoriesPerRun: number;
    ttlDaysText: string;
    kinds: MemoryKind[];
    keywordsText: string;
    focusText: string;
  }

  let {
    open = $bindable(false),
    rule,
    saving = false,
    onSave,
  }: {
    open: boolean;
    rule: MemoryRule | null;
    saving?: boolean;
    onSave: (configuration: MemoryRuleConfiguration) => Promise<void> | void;
  } = $props();

  let draft = $state<Draft>(emptyDraft());

  function emptyDraft(): Draft {
    return {
      minConfidence: 0.6,
      maxMemoriesPerRun: 20,
      ttlDaysText: '',
      kinds: [...MEMORY_KINDS],
      keywordsText: '',
      focusText: '',
    };
  }

  $effect(() => {
    if (open && rule) {
      draft = {
        minConfidence: rule.configuration.minConfidence,
        maxMemoriesPerRun: rule.configuration.maxMemoriesPerRun,
        ttlDaysText: rule.configuration.ttlDays === null ? '' : String(rule.configuration.ttlDays),
        kinds: [...rule.configuration.kinds],
        keywordsText: rule.configuration.keywords.join(', '),
        focusText: rule.configuration.focus.join(', '),
      };
    }
  });

  function toggleKind(kind: MemoryKind, checked: boolean): void {
    draft.kinds = checked
      ? [...new Set([...draft.kinds, kind])]
      : draft.kinds.filter((entry) => entry !== kind);
  }

  function splitList(value: string): string[] {
    return [
      ...new Set(
        value
          .split(/[\n,]/)
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ];
  }

  function buildConfiguration(): MemoryRuleConfiguration | null {
    const ttlDays = draft.ttlDaysText.trim() === '' ? null : Number(draft.ttlDaysText);
    if (ttlDays !== null && (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 3650)) {
      return null;
    }
    const maxPerRun = Number(draft.maxMemoriesPerRun);
    if (!Number.isInteger(maxPerRun) || maxPerRun < 1 || maxPerRun > 100) return null;
    const confidence = Number(draft.minConfidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
    if (draft.kinds.length === 0) return null;
    return {
      keywords: splitList(draft.keywordsText),
      kinds: draft.kinds,
      focus: splitList(draft.focusText),
      extractionModel: rule?.configuration.extractionModel ?? null,
      minConfidence: confidence,
      ttlDays,
      maxMemoriesPerRun: maxPerRun,
    };
  }

  let validationError = $state('');

  async function submit(): Promise<void> {
    const configuration = buildConfiguration();
    if (!configuration) {
      validationError =
        'Check confidence (0–1), per-run cap (1–100), TTL (1–3650 days or empty), and at least one kind.';
      return;
    }
    validationError = '';
    await onSave(configuration);
  }
</script>

<Dialog bind:open>
  <DialogContent class="max-w-xl">
    <DialogHeader>
      <DialogTitle>Configure {rule?.name ?? 'memory rule'}</DialogTitle>
      <DialogDescription>
        Shape what this rule extracts and how confidently it publishes. Extraction runs after
        conversations settle.
      </DialogDescription>
    </DialogHeader>

    <div class="grid gap-4 py-2">
      <div class="grid gap-2">
        <Label for="memory-confidence">Minimum confidence: {Math.round(draft.minConfidence * 100)}%</Label>
        <Input
          id="memory-confidence"
          type="range"
          min="0"
          max="1"
          step="0.05"
          bind:value={draft.minConfidence}
        />
      </div>

      <div class="grid grid-cols-2 gap-4">
        <div class="grid gap-2">
          <Label for="memory-cap">Max memories per run</Label>
          <Input
            id="memory-cap"
            type="number"
            min="1"
            max="100"
            bind:value={draft.maxMemoriesPerRun}
          />
        </div>
        <div class="grid gap-2">
          <Label for="memory-ttl">TTL days (empty = permanent)</Label>
          <Input
            id="memory-ttl"
            type="number"
            min="1"
            max="3650"
            placeholder="Never expire"
            bind:value={draft.ttlDaysText}
          />
        </div>
      </div>

      <div class="grid gap-2">
        <Label>Memory kinds</Label>
        <div class="flex flex-wrap gap-2">
          {#each MEMORY_KINDS as kind (kind)}
            <label
              class="flex cursor-pointer items-center gap-1.5 rounded-full border border-border px-3 py-1 text-caption has-[:checked]:border-primary has-[:checked]:bg-primary/10"
            >
              <input
                type="checkbox"
                class="accent-primary"
                checked={draft.kinds.includes(kind)}
                onchange={(event) => toggleKind(kind, event.currentTarget.checked)}
              />
              {MEMORY_KIND_LABELS[kind]}
            </label>
          {/each}
        </div>
      </div>

      <div class="grid gap-2">
        <Label for="memory-keywords">Keyword gate (comma or newline separated)</Label>
        <Textarea
          id="memory-keywords"
          rows={2}
          placeholder="e.g. deploy, release, convention"
          bind:value={draft.keywordsText}
        />
        <p class="text-caption text-muted-foreground">
          When set, only conversations containing at least one keyword are evaluated.
        </p>
      </div>

      <div class="grid gap-2">
        <Label for="memory-focus">Focus areas</Label>
        <Textarea
          id="memory-focus"
          rows={2}
          placeholder="What the extractor should look for"
          bind:value={draft.focusText}
        />
      </div>

      {#if validationError}
        <p class="text-caption text-destructive">{validationError}</p>
      {/if}
    </div>

    <DialogFooter>
      <Button variant="outline" onclick={() => (open = false)} disabled={saving}>Cancel</Button>
      <Button onclick={submit} disabled={saving || !rule}>
        {saving ? 'Saving…' : 'Save configuration'}
      </Button>
    </DialogFooter>
  </DialogContent>
</Dialog>
