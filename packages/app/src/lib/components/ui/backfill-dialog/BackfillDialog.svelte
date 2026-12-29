<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import * as Select from '$lib/components/ui/select';
  import History from '@lucide/svelte/icons/history';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import {
    BACKFILL_RANGE_OPTIONS,
    CUSTOM_BACKFILL_RANGE,
    DEFAULT_BACKFILL_MAX_CONVERSATIONS,
    DEFAULT_BACKFILL_RANGE,
    MAX_BACKFILL_MAX_CONVERSATIONS,
    normalizeBackfillBudget,
    resolveBackfillWindow,
    toDateTimeLocalValue,
    type BackfillRangePreset,
  } from './backfill-window';

  export interface BackfillDialogSubmission {
    startMs: number;
    endMs: number;
    maxConversations: number;
    rangeLabel: string;
  }

  let {
    open = $bindable(false),
    targetName = '',
    busy = false,
    confirmLabel = 'Start scan',
    submit,
  }: {
    open?: boolean;
    /** Name of the goal/rule the scan runs for, shown in the description. */
    targetName?: string;
    /** External busy flag, e.g. while the parent performs other mutations. */
    busy?: boolean;
    confirmLabel?: string;
    /** Called with the resolved window; the dialog closes only if it does not throw. */
    submit: (input: BackfillDialogSubmission) => Promise<void> | void;
  } = $props();

  let preset = $state<BackfillRangePreset>(DEFAULT_BACKFILL_RANGE);
  let customStart = $state('');
  let customEnd = $state('');
  let budgetInput = $state(String(DEFAULT_BACKFILL_MAX_CONVERSATIONS));
  let submitting = $state(false);

  function resetForm(): void {
    preset = DEFAULT_BACKFILL_RANGE;
    budgetInput = String(DEFAULT_BACKFILL_MAX_CONVERSATIONS);
    const end = new Date();
    end.setSeconds(0, 0);
    const endMs = end.getTime();
    customEnd = toDateTimeLocalValue(endMs);
    customStart = toDateTimeLocalValue(endMs - 30 * 24 * 60 * 60 * 1000);
  }

  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) resetForm();
    wasOpen = open;
  });

  const windowResult = $derived(
    resolveBackfillWindow({
      preset,
      customStart,
      customEnd,
    }),
  );
  const budgetResult = $derived(normalizeBackfillBudget(budgetInput));
  const inFlight = $derived(busy || submitting);
  const canSubmit = $derived(windowResult.ok && budgetResult.ok && !inFlight);

  async function handleSubmit(): Promise<void> {
    if (!windowResult.ok || !budgetResult.ok || inFlight) return;
    submitting = true;
    try {
      await submit({
        startMs: windowResult.window.startMs,
        endMs: windowResult.window.endMs,
        maxConversations: budgetResult.value,
        rangeLabel: windowResult.window.rangeLabel,
      });
      open = false;
    } finally {
      submitting = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="z-(--z-popover) rounded-md border-border shadow-none sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title class="flex items-center gap-2">
        <History class="size-4 text-muted-foreground" />
        Scan past conversations
      </Dialog.Title>
      <Dialog.Description>
        Queue a background scan of stored conversations{targetName
          ? ` for "${targetName}"`
          : ''}. Results appear as the scan progresses; conversations already covered are not
        reprocessed.
      </Dialog.Description>
    </Dialog.Header>

    <form
      class="my-4 grid gap-3"
      onsubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      <div class="grid gap-1.5">
        <Label for="backfill-range" class="text-caption font-medium text-muted-foreground">
          Time range
        </Label>
        <Select.Root
          type="single"
          value={preset}
          onValueChange={(value: string) => (preset = value as BackfillRangePreset)}
        >
          <Select.Trigger id="backfill-range" class="h-8 justify-between text-body">
            {preset === CUSTOM_BACKFILL_RANGE
              ? 'Custom range'
              : BACKFILL_RANGE_OPTIONS.find((option) => option.value === preset)?.label}
          </Select.Trigger>
          <Select.Content class="rounded-md border-border">
            {#each BACKFILL_RANGE_OPTIONS as option (option.value)}
              <Select.Item value={option.value} class="text-body">{option.label}</Select.Item>
            {/each}
            <Select.Item value={CUSTOM_BACKFILL_RANGE} class="text-body">Custom range</Select.Item>
          </Select.Content>
        </Select.Root>
      </div>

      {#if preset === CUSTOM_BACKFILL_RANGE}
        <div class="grid grid-cols-2 gap-2">
          <div class="grid gap-1.5">
            <Label for="backfill-start" class="text-caption font-medium text-muted-foreground">
              From
            </Label>
            <Input
              id="backfill-start"
              type="datetime-local"
              bind:value={customStart}
              class="h-8 text-body shadow-none"
            />
          </div>
          <div class="grid gap-1.5">
            <Label for="backfill-end" class="text-caption font-medium text-muted-foreground">
              To
            </Label>
            <Input
              id="backfill-end"
              type="datetime-local"
              bind:value={customEnd}
              class="h-8 text-body shadow-none"
            />
          </div>
        </div>
      {/if}

      <div class="grid gap-1.5">
        <Label for="backfill-budget" class="text-caption font-medium text-muted-foreground">
          Maximum conversations
        </Label>
        <Input
          id="backfill-budget"
          type="number"
          min="1"
          max={MAX_BACKFILL_MAX_CONVERSATIONS}
          step="100"
          bind:value={budgetInput}
          class="h-8 text-body shadow-none"
        />
        <span class="text-micro text-muted-foreground">
          Each conversation is sent to the analysis model. This cap bounds scan runtime and cost
          (up to {MAX_BACKFILL_MAX_CONVERSATIONS.toLocaleString()}).
        </span>
      </div>

      <div class="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-caption leading-relaxed">
        {#if windowResult.ok && budgetResult.ok}
          <span class="text-foreground">{windowResult.window.rangeLabel}</span>
          <span class="text-muted-foreground">
            · up to {budgetResult.value.toLocaleString()} conversation{budgetResult.value === 1
              ? ''
              : 's'}
          </span>
        {:else}
          <span class="text-destructive">
            {!windowResult.ok ? windowResult.error : !budgetResult.ok ? budgetResult.error : ''}
          </span>
        {/if}
      </div>
    </form>

    <Dialog.Footer>
      <Button
        variant="outline"
        class="h-8 text-label font-medium shadow-none"
        disabled={inFlight}
        onclick={() => (open = false)}
      >
        Cancel
      </Button>
      <Button
        class="h-8 gap-1.5 px-3 text-label font-medium shadow-none"
        disabled={!canSubmit}
        onclick={() => void handleSubmit()}
      >
        {#if inFlight}<LoaderCircle class="size-3.5 animate-spin" />{/if}
        {confirmLabel}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
