<script lang="ts">
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import { Input } from '$lib/components/ui/input';
  import { Button } from '$lib/components/ui/button';
  import {
    NAMING_CONVENTIONS,
    type Guide,
    type NamingConvention,
  } from '@provon/guides/definitions';
  import TagInput from '../controls/TagInput.svelte';
  import { validateRuleConfigDraft, type RuleEditorState } from './rule-config-draft';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';

  let {
    rule,
    editor,
    saving = false,
    onDraftChange,
  }: {
    rule: Guide;
    editor: RuleEditorState;
    saving?: boolean;
    onDraftChange?: () => void;
  } = $props();

  const draft = $derived(editor.draft);
  const errors = $derived(validateRuleConfigDraft(rule, draft));

  function lineTags(text: string): string[] {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function joinTags(tags: string[]): string {
    return tags.join('\n');
  }

  function updateInclude(tags: string[]): void {
    draft.includeText = joinTags(tags);
    onDraftChange?.();
  }

  function updateExclude(tags: string[]): void {
    draft.excludeText = joinTags(tags);
    onDraftChange?.();
  }

  function updateHeadings(tags: string[]): void {
    draft.requiredHeadingsText = joinTags(tags);
    onDraftChange?.();
  }

  function addRequiredFile(): void {
    draft.requiredFiles = [...draft.requiredFiles, { pattern: '', nonEmpty: false }];
    onDraftChange?.();
  }

  function updateRequiredFile(index: number, patch: Partial<{ pattern: string; nonEmpty: boolean }>): void {
    draft.requiredFiles = draft.requiredFiles.map((entry, entryIndex) =>
      entryIndex === index ? { ...entry, ...patch } : entry,
    );
    onDraftChange?.();
  }

  function removeRequiredFile(index: number): void {
    draft.requiredFiles = draft.requiredFiles.filter((_, entryIndex) => entryIndex !== index);
    onDraftChange?.();
  }

  function addTerm(): void {
    draft.terms = [...draft.terms, { prefer: '', avoidText: '' }];
    onDraftChange?.();
  }

  function updateTerm(index: number, patch: Partial<{ prefer: string; avoidText: string }>): void {
    draft.terms = draft.terms.map((entry, entryIndex) =>
      entryIndex === index ? { ...entry, ...patch } : entry,
    );
    onDraftChange?.();
  }

  function removeTerm(index: number): void {
    draft.terms = draft.terms.filter((_, entryIndex) => entryIndex !== index);
    onDraftChange?.();
  }

  function setConvention(value: string): void {
    draft.convention = value as NamingConvention;
    onDraftChange?.();
  }

  function setCaseSensitive(checked: boolean): void {
    draft.caseSensitive = checked;
    onDraftChange?.();
  }
</script>

<form
  id="rule-config-{rule.id}"
  class="grid gap-4 rounded-xl bg-muted/40 p-4"
  onsubmit={(event) => event.preventDefault()}
>
  {#if rule.key === 'file-naming'}
    <div class="space-y-1.5">
      <Label for="rule-include-{rule.id}" class="text-caption font-medium text-foreground">
        Files to check
      </Label>
      <TagInput
        id="rule-include-{rule.id}"
        ariaLabel="Glob patterns to include"
        placeholder="src/**/*.ts — press Enter"
        value={lineTags(draft.includeText)}
        disabled={saving}
        onChange={updateInclude}
      />
    </div>
    <div class="space-y-1.5">
      <Label for="rule-exclude-{rule.id}" class="text-caption font-medium text-foreground">
        Excluded files
      </Label>
      <TagInput
        id="rule-exclude-{rule.id}"
        ariaLabel="Glob patterns to exclude"
        placeholder="**/*.test.* — press Enter"
        value={lineTags(draft.excludeText)}
        disabled={saving}
        onChange={updateExclude}
      />
    </div>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="space-y-1.5">
        <Label for="rule-convention-{rule.id}" class="text-caption font-medium text-foreground">
          Naming convention
        </Label>
        <Select.Root
          type="single"
          value={draft.convention}
          onValueChange={setConvention}
          disabled={saving}
        >
          <Select.Trigger
            id="rule-convention-{rule.id}"
            class="h-8 w-full justify-between text-caption"
            aria-label="Naming convention"
          >
            {draft.convention}
          </Select.Trigger>
          <Select.Content class="rounded-md border-border">
            {#each NAMING_CONVENTIONS as convention}
              <Select.Item value={convention} class="text-caption">{convention}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
      {#if draft.convention === 'regex'}
        <div class="space-y-1.5">
          <Label for="rule-regex-{rule.id}" class="text-caption font-medium text-foreground">
            Pattern
          </Label>
          <Input
            id="rule-regex-{rule.id}"
            class="h-8 font-mono"
            placeholder="^[a-z0-9-]+$"
            value={draft.regex}
            disabled={saving}
            oninput={(event) => {
              draft.regex = event.currentTarget.value;
              onDraftChange?.();
            }}
          />
          {#if errors.regex}
            <p class="text-micro text-destructive">{errors.regex}</p>
          {/if}
        </div>
      {/if}
    </div>
  {:else if rule.key === 'required-files'}
    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-caption font-medium text-foreground">Required files</span>
        <Button variant="ghost" size="sm" disabled={saving} onclick={addRequiredFile}>
          <Plus class="size-3.5" /> Add file
        </Button>
      </div>
      {#if draft.requiredFiles.length === 0}
        <p class="text-micro text-muted-foreground">
          No required files configured — this rule is not delivered to agents.
        </p>
      {:else}
        {#each draft.requiredFiles as entry, index (index)}
          <div class="flex items-center gap-2">
            <Input
              class="h-8 flex-1"
              placeholder="README.md or docs/**/*.md"
              value={entry.pattern}
              disabled={saving}
              oninput={(event) => updateRequiredFile(index, { pattern: event.currentTarget.value })}
            />
            <label class="flex items-center gap-1.5 text-micro text-muted-foreground">
              <input
                type="checkbox"
                checked={entry.nonEmpty}
                disabled={saving}
                onchange={(event) =>
                  updateRequiredFile(index, { nonEmpty: event.currentTarget.checked })}
              />
              Non-empty
            </label>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Remove required file"
              disabled={saving}
              onclick={() => removeRequiredFile(index)}
            >
              <X class="size-3.5" />
            </Button>
          </div>
        {/each}
      {/if}
      {#if errors.requiredFiles}
        <p class="text-micro text-destructive">{errors.requiredFiles}</p>
      {/if}
    </div>
  {:else if rule.key === 'docs-terminology'}
    <div class="space-y-1.5">
      <Label for="rule-include-{rule.id}" class="text-caption font-medium text-foreground">
        Documents to check
      </Label>
      <TagInput
        id="rule-include-{rule.id}"
        ariaLabel="Glob patterns to include"
        placeholder="**/*.md — press Enter"
        value={lineTags(draft.includeText)}
        disabled={saving}
        onChange={updateInclude}
      />
    </div>
    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <span class="text-caption font-medium text-foreground">Terminology</span>
        <Button variant="ghost" size="sm" disabled={saving} onclick={addTerm}>
          <Plus class="size-3.5" /> Add term
        </Button>
      </div>
      {#if draft.terms.length === 0}
        <p class="text-micro text-muted-foreground">
          No terminology configured — this rule is not delivered to agents.
        </p>
      {:else}
        {#each draft.terms as entry, index (index)}
          <div class="flex items-center gap-2">
            <Input
              class="h-8 w-40"
              placeholder="Use"
              value={entry.prefer}
              disabled={saving}
              oninput={(event) => updateTerm(index, { prefer: event.currentTarget.value })}
            />
            <Input
              class="h-8 flex-1"
              placeholder="Avoid: old term, another term"
              value={entry.avoidText}
              disabled={saving}
              oninput={(event) => updateTerm(index, { avoidText: event.currentTarget.value })}
            />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Remove term"
              disabled={saving}
              onclick={() => removeTerm(index)}
            >
              <X class="size-3.5" />
            </Button>
          </div>
        {/each}
      {/if}
      {#if errors.terms}
        <p class="text-micro text-destructive">{errors.terms}</p>
      {/if}
      <label class="flex items-center gap-2 text-caption text-muted-foreground">
        <Switch
          checked={draft.caseSensitive}
          disabled={saving}
          onCheckedChange={(checked) => setCaseSensitive(Boolean(checked))}
          aria-label="Match terms case-sensitively"
        />
        Match case-sensitively
      </label>
    </div>
  {:else if rule.key === 'docs-structure'}
    <div class="space-y-1.5">
      <Label for="rule-include-{rule.id}" class="text-caption font-medium text-foreground">
        Documents to check
      </Label>
      <TagInput
        id="rule-include-{rule.id}"
        ariaLabel="Glob patterns to include"
        placeholder="**/*.md — press Enter"
        value={lineTags(draft.includeText)}
        disabled={saving}
        onChange={updateInclude}
      />
    </div>
    <div class="space-y-1.5">
      <Label for="rule-headings-{rule.id}" class="text-caption font-medium text-foreground">
        Required headings
      </Label>
      <TagInput
        id="rule-headings-{rule.id}"
        ariaLabel="Required Markdown headings"
        placeholder="Verification — press Enter"
        value={lineTags(draft.requiredHeadingsText)}
        disabled={saving}
        onChange={updateHeadings}
      />
      <p class="text-micro text-muted-foreground">
        Exact ATX heading text, case-sensitive. No headings means the rule is not delivered to agents.
      </p>
    </div>
  {:else if rule.key === 'ui-visual'}
    <div class="space-y-1.5">
      <Label for="rule-include-{rule.id}" class="text-caption font-medium text-foreground">
        Page files to review
      </Label>
      <TagInput
        id="rule-include-{rule.id}"
        ariaLabel="Glob patterns to include"
        placeholder="**/*.html — press Enter"
        value={lineTags(draft.includeText)}
        disabled={saving}
        onChange={updateInclude}
      />
    </div>
    <div class="space-y-1.5">
      <Label for="rule-rubric-{rule.id}" class="text-caption font-medium text-foreground">
        Visual rubric
      </Label>
      <textarea
        id="rule-rubric-{rule.id}"
        class="min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-caption text-foreground"
        placeholder="Describe what a compliant page must show."
        value={draft.rubric}
        disabled={saving}
        oninput={(event) => {
          draft.rubric = event.currentTarget.value;
          onDraftChange?.();
        }}
      ></textarea>
      <p class="text-micro leading-relaxed text-muted-foreground">
        Injected into the agent's session context so it can review the page itself.
      </p>
    </div>
  {:else if rule.key === 'custom'}
    <div class="space-y-1.5">
      <Label for="rule-title-{rule.id}" class="text-caption font-medium text-foreground">
        Title
      </Label>
      <Input
        id="rule-title-{rule.id}"
        class="h-8"
        placeholder="Release notes"
        value={draft.title}
        disabled={saving}
        oninput={(event) => {
          draft.title = event.currentTarget.value;
          onDraftChange?.();
        }}
      />
      {#if errors.title}
        <p class="text-micro text-destructive">{errors.title}</p>
      {/if}
    </div>
    <div class="space-y-1.5">
      <Label for="rule-instruction-{rule.id}" class="text-caption font-medium text-foreground">
        Instructions
      </Label>
      <textarea
        id="rule-instruction-{rule.id}"
        class="min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-caption text-foreground"
        placeholder="Describe the practice the agent should follow."
        value={draft.instruction}
        disabled={saving}
        oninput={(event) => {
          draft.instruction = event.currentTarget.value;
          onDraftChange?.();
        }}
      ></textarea>
      {#if errors.instruction}
        <p class="text-micro text-destructive">{errors.instruction}</p>
      {/if}
    </div>
    <div class="space-y-1.5">
      <Label for="rule-include-{rule.id}" class="text-caption font-medium text-foreground">
        Files this guide applies to
      </Label>
      <TagInput
        id="rule-include-{rule.id}"
        ariaLabel="Glob patterns to include"
        placeholder="src/**/*.ts — press Enter"
        value={lineTags(draft.includeText)}
        disabled={saving}
        onChange={updateInclude}
      />
    </div>
    <div class="space-y-1.5">
      <Label for="rule-exclude-{rule.id}" class="text-caption font-medium text-foreground">
        Excluded files
      </Label>
      <TagInput
        id="rule-exclude-{rule.id}"
        ariaLabel="Glob patterns to exclude"
        placeholder="**/*.test.* — press Enter"
        value={lineTags(draft.excludeText)}
        disabled={saving}
        onChange={updateExclude}
      />
    </div>
  {/if}
</form>
