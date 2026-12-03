<script lang="ts" generics="T extends { id: string }">
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as RadioGroup from '$lib/components/ui/radio-group';
  import type { FindingDismissalReason } from '@provon/diagnostics/types';
  import { FINDING_DISMISSAL_OPTIONS } from './finding-dismissal';
  import X from '@lucide/svelte/icons/x';

  let {
    open = $bindable(false),
    findings,
    submit,
  }: {
    open?: boolean;
    findings: T[];
    submit: (findings: T[], reason: FindingDismissalReason) => void | Promise<void>;
  } = $props();

  let reason = $state<FindingDismissalReason | ''>('');
  let submitting = $state(false);

  $effect(() => {
    if (!open) reason = '';
  });

  async function confirmDismissal(): Promise<void> {
    if (findings.length === 0 || !reason || submitting) return;
    submitting = true;
    try {
      await submit(findings, reason);
      open = false;
    } finally {
      submitting = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="rounded-md border-border shadow-none sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{findings.length === 1 ? 'Ignore this Finding?' : `Ignore ${findings.length} Findings?`}</Dialog.Title>
      <Dialog.Description>
        Choose a reason so ignored Findings remain auditable and diagnostic quality can improve.
      </Dialog.Description>
    </Dialog.Header>

    <RadioGroup.Root bind:value={reason} class="gap-2 py-1">
      {#each FINDING_DISMISSAL_OPTIONS as option (option.value)}
        <label
          class="flex cursor-pointer items-start gap-3 rounded-md border border-border/60 p-3 hover:bg-muted/30 has-[[data-checked]]:border-primary/60 has-[[data-checked]]:bg-primary/5"
        >
          <RadioGroup.Item value={option.value} class="mt-0.5" />
          <span class="min-w-0">
            <span class="block text-label font-medium text-foreground">{option.label}</span>
            <span class="mt-0.5 block text-caption leading-relaxed text-muted-foreground">
              {option.description}
            </span>
          </span>
        </label>
      {/each}
    </RadioGroup.Root>

    <Dialog.Footer>
      <Button variant="ghost" disabled={submitting} onclick={() => (open = false)}>Cancel</Button>
      <Button variant="destructive" disabled={!reason || submitting} onclick={() => void confirmDismissal()}>
        <X class="size-3.5" /> Ignore Finding
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
