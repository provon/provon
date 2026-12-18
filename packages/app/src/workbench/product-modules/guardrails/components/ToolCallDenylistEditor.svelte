<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import GuardrailField from './GuardrailField.svelte';
  import TagInput from '../../rules/controls/TagInput.svelte';
  import { joinCommaTags, parseTagList } from '../../rules/controls/tag-input';
  import {
    TOOL_CALL_DENYLIST_OPERATOR_LABELS,
    TOOL_CALL_DENYLIST_OPERATORS,
    toolCallDenylistOperatorRequiresValue,
    type ToolCallDenylistRuleDraft,
  } from '../guardrail-rule-state';

  /**
   * Editor for one rule's ordered deny conditions. The tool pattern and value
   * are inherently free-form; everything else stays a choice, and optional
   * labels live behind a disclosure so the common case stays short.
   */
  let {
    ruleId,
    drafts,
    onAdd,
    onRemove,
    onOperatorChange,
    onSave,
  }: {
    ruleId: string;
    drafts: readonly ToolCallDenylistRuleDraft[];
    onAdd: () => void;
    onRemove: (index: number) => void;
    onOperatorChange: (draft: ToolCallDenylistRuleDraft, value: string | undefined) => void;
    onSave: () => void;
  } = $props();
</script>

<div class="space-y-2">
  {#if drafts.length === 0}
    <p class="rounded-md border border-dashed border-border/70 px-3 py-2.5 text-caption text-muted-foreground">
      No conditions. This rule does not block any tool call.
    </p>
  {/if}

  {#each drafts as draft, index (draft.key)}
    {@const needsValue = toolCallDenylistOperatorRequiresValue(draft.op)}
    {@const isListValue = draft.op === 'any_of' || draft.op === 'none_of'}
    {@const fieldId = `${ruleId}-${draft.key}`}
    <div class="rounded-lg border border-border/60 bg-card p-3">
      <div class="flex items-center justify-between gap-3">
        <span class="text-label font-medium">Condition {index + 1}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-destructive"
          aria-label="Remove condition"
          onclick={() => onRemove(index)}
        >
          <Trash2 class="size-3.5" />
        </Button>
      </div>

      <div class="mt-2.5 grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        <GuardrailField
          label="Tool"
          for={`${fieldId}-tool`}
          helper="Tool name or pattern. Use * as a wildcard, for example send_*."
        >
          <Input
            id={`${fieldId}-tool`}
            bind:value={draft.toolPattern}
            placeholder="refund_order"
            onchange={() => onSave()}
            class="h-8 text-label shadow-none"
          />
        </GuardrailField>

        <GuardrailField
          label="Argument"
          for={`${fieldId}-field`}
          helper="Argument field to inspect. Leave blank to match any call to the tool."
        >
          <Input
            id={`${fieldId}-field`}
            bind:value={draft.fieldPath}
            placeholder="Any argument"
            onchange={() => onSave()}
            class="h-8 text-label shadow-none"
          />
        </GuardrailField>

        <GuardrailField label="Condition" for={`${fieldId}-op`}>
          <Select.Root
            type="single"
            value={draft.op}
            onValueChange={(value) => onOperatorChange(draft, value)}
          >
            <Select.Trigger
              id={`${fieldId}-op`}
              class="h-8 w-full justify-between rounded-md text-label shadow-none"
            >
              {TOOL_CALL_DENYLIST_OPERATOR_LABELS[draft.op]}
            </Select.Trigger>
            <Select.Content class="rounded-md border-border">
              {#each TOOL_CALL_DENYLIST_OPERATORS as [value, label] (value)}
                <Select.Item {value} class="text-label">{label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </GuardrailField>

        <GuardrailField
          label="Value"
          for={`${fieldId}-value`}
          helper={draft.op === 'any_of' || draft.op === 'none_of'
            ? 'Separate multiple values with commas.'
            : undefined}
        >
          {#if needsValue && isListValue}
            <TagInput
              id={`${fieldId}-value`}
              ariaLabel={`Value list for condition ${index + 1}`}
              placeholder="admin, finance — press Enter"
              value={parseTagList(draft.value)}
              onChange={(tags) => {
                draft.value = joinCommaTags(tags);
                onSave();
              }}
            />
          {:else if needsValue}
            <Input
              id={`${fieldId}-value`}
              bind:value={draft.value}
              placeholder="50"
              onchange={() => onSave()}
              class="h-8 text-label shadow-none"
            />
          {:else}
            <div
              class="flex h-8 items-center rounded-md border border-border/60 bg-muted/40 px-2 text-label text-muted-foreground"
              title="This condition does not take a value"
            >
              No value
            </div>
          {/if}
        </GuardrailField>
      </div>

      <details class="group mt-2.5">
        <summary
          class="inline-flex cursor-pointer list-none items-center gap-1 text-caption text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden"
        >
          <ChevronDown class="size-3 transition-transform group-open:rotate-180" />
          Label and reason (optional)
        </summary>
        <div class="mt-2 grid gap-3 sm:grid-cols-2">
          <GuardrailField label="Policy label" for={`${fieldId}-id`}>
            <Input
              id={`${fieldId}-id`}
              bind:value={draft.id}
              placeholder="large-refund"
              onchange={() => onSave()}
              class="h-8 text-label shadow-none"
            />
          </GuardrailField>
          <GuardrailField label="Reason" for={`${fieldId}-reason`}>
            <Input
              id={`${fieldId}-reason`}
              bind:value={draft.reason}
              placeholder="Refunds over 50 require review"
              onchange={() => onSave()}
              class="h-8 text-label shadow-none"
            />
          </GuardrailField>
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
    Add condition
  </Button>
</div>
