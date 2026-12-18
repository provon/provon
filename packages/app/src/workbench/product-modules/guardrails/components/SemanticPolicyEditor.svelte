<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { Segmented } from '$lib/components/ui/segmented';
  import { Textarea } from '$lib/components/ui/textarea';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import GuardrailField from './GuardrailField.svelte';
  import TagInput from '../../rules/controls/TagInput.svelte';
  import { joinCommaTags, parseTagList } from '../../rules/controls/tag-input';
  import {
    togglePolicyDirection,
    type SemanticPolicyDraft,
  } from '../semantic-guardrail-params';

  /**
   * One card per semantic policy. Every knob except the policy text and the
   * optional checker category allowlist is a choice, and the allowlist stays
   * folded so the common case is three controls plus the policy itself.
   */
  let {
    drafts,
    duplicateIds,
    modelOptions,
    onAdd,
    onRemove,
    onSave,
  }: {
    drafts: readonly SemanticPolicyDraft[];
    duplicateIds: Set<string>;
    modelOptions: GatewayModelOption[];
    onAdd: () => void;
    onRemove: (index: number) => void;
    onSave: () => void;
  } = $props();

  const actionOptions = [
    { value: 'block' as const, label: 'Block', description: 'Stop matching traffic' },
    { value: 'audit' as const, label: 'Log', description: 'Record without blocking' },
  ];

  const failureOptions = [
    {
      value: 'closed' as const,
      label: 'Block',
      description: 'Fail closed: block when the checker is unavailable.',
    },
    {
      value: 'open' as const,
      label: 'Allow',
      description: 'Fail open: allow and record an alert.',
    },
  ];
</script>

<div class="space-y-2">
  {#each drafts as policyDraft, policyIndex (policyDraft)}
    {@const idPrefix = `semantic-policy-${policyIndex}`}
    {@const duplicate = duplicateIds.has(policyDraft.id.trim())}
    <div class="rounded-lg border border-border/60 bg-card p-3">
      <div class="flex items-center justify-between gap-3">
        <div class="flex min-w-0 items-center gap-2">
          <span class="text-label font-medium">Policy {policyIndex + 1}</span>
          {#if duplicate}
            <span
              class="inline-flex h-4 items-center gap-1 rounded border border-destructive/20 bg-destructive/10 px-1.5 text-micro font-medium text-destructive"
              title="Policy ids must be unique."
            >
              <CircleAlert class="size-3" />
              Duplicate id
            </span>
          {/if}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-destructive"
          aria-label="Remove policy"
          onclick={() => onRemove(policyIndex)}
        >
          <Trash2 class="size-3.5" />
        </Button>
      </div>

      <div class="mt-2.5 grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <GuardrailField label="Policy id" for={`${idPrefix}-id`}>
          <Input
            id={`${idPrefix}-id`}
            bind:value={policyDraft.id}
            placeholder="customer-qa"
            onchange={() => onSave()}
            class="h-8 text-label shadow-none"
          />
        </GuardrailField>
        <GuardrailField label="Checker model" for={`${idPrefix}-model`}>
          <ModelSelect
            id={`${idPrefix}-model`}
            value={policyDraft.model}
            options={modelOptions}
            placeholder="Default decision model"
            onValueChange={(value) => {
              policyDraft.model = value;
              onSave();
            }}
          />
        </GuardrailField>
        <GuardrailField
          label="Tool patterns"
          for={`${idPrefix}-tool-patterns`}
          helper="Leave blank to check every tool call."
        >
          <TagInput
            id={`${idPrefix}-tool-patterns`}
            ariaLabel="Tool patterns"
            placeholder="Bash, Write, mcp__* — blank checks all"
            value={parseTagList(policyDraft.toolPatternsText)}
            onChange={(tags) => {
              policyDraft.toolPatternsText = joinCommaTags(tags);
              onSave();
            }}
          />
        </GuardrailField>
      </div>

      <div class="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        <GuardrailField label="When triggered">
          <Segmented
            value={policyDraft.action}
            ariaLabel={`Policy ${policyIndex + 1} action`}
            options={actionOptions}
            onValueChange={(value) => {
              policyDraft.action = value;
              onSave();
            }}
          />
        </GuardrailField>

        <GuardrailField label="If the checker fails">
          <Segmented
            value={policyDraft.onCheckerError}
            ariaLabel={`Policy ${policyIndex + 1} failure policy`}
            options={failureOptions}
            onValueChange={(value) => {
              policyDraft.onCheckerError = value;
              onSave();
            }}
          />
        </GuardrailField>

        <GuardrailField label="Directions">
          <div class="flex h-8 items-center gap-4">
            {#each ['input', 'output'] as direction (direction)}
              <label
                class="flex cursor-pointer items-center gap-1.5 text-label"
                for={`${idPrefix}-${direction}`}
              >
                <Checkbox
                  id={`${idPrefix}-${direction}`}
                  checked={policyDraft.directions.includes(direction as 'input' | 'output')}
                  onCheckedChange={() => {
                    togglePolicyDirection(policyDraft, direction as 'input' | 'output');
                    onSave();
                  }}
                />
                {direction === 'input' ? 'Input' : 'Output'}
              </label>
            {/each}
          </div>
        </GuardrailField>
      </div>

      <div class="mt-3">
        <Label
          class="text-caption font-normal text-muted-foreground"
          for={`${idPrefix}-policy`}
        >
          Policy
        </Label>
        <Textarea
          id={`${idPrefix}-policy`}
          bind:value={policyDraft.policy}
          placeholder="Reject answers that disclose internal pricing or unreleased roadmap details."
          onchange={() => onSave()}
          rows={3}
          class="mt-1.5 min-w-0 resize-y text-label shadow-none"
        />
      </div>

      <details class="group mt-2.5">
        <summary
          class="inline-flex cursor-pointer list-none items-center gap-1 text-caption text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden"
        >
          <ChevronDown class="size-3 transition-transform group-open:rotate-180" />
          Reported categories (optional)
        </summary>
        <div class="mt-2">
          <TagInput
            id={`${idPrefix}-categories`}
            ariaLabel="Reported categories"
            placeholder="pii, pricing — blank accepts any category"
            value={parseTagList(policyDraft.categoriesText)}
            onChange={(tags) => {
              policyDraft.categoriesText = joinCommaTags(tags);
              onSave();
            }}
          />
        </div>
      </details>
    </div>
  {/each}

  <Button
    type="button"
    variant="ghost"
    size="sm"
    class="h-7 rounded-md px-2 text-caption font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
    onclick={onAdd}
  >
    <Plus class="size-3.5" />
    Add policy
  </Button>
</div>
