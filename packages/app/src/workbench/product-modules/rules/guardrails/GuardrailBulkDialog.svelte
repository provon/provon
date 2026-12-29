<script lang="ts">
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import type { GuardrailRulesController } from './guardrail-rules-controller.svelte';

  /**
   * Single confirmation dialog for Observe-all / Pause-all. The controller
   * owns the kind/running state so both the wide toolbar menu and the narrow
   * PageToolbar overflow menu drive this one dialog.
   */
  let { c }: { c: GuardrailRulesController } = $props();

  const title = $derived(
    c.bulkKind === 'observe' ? 'Observe all guardrails?' : 'Pause all guardrails?',
  );
  const description = $derived(
    c.bulkKind === 'observe'
      ? 'Every enabled guardrail switches to Log only. Matches are recorded, but nothing is blocked or rewritten; you can restore individual actions from their cards.'
      : 'Every added guardrail is switched off, so no checks run on traffic. Re-enable rules from their cards.',
  );
  const confirmLabel = $derived(c.bulkKind === 'observe' ? 'Observe all' : 'Pause all');
</script>

<AlertDialog.Root
  open={c.bulkKind !== null}
  onOpenChange={(open) => {
    if (!open) c.closeBulk();
  }}
>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>{title}</AlertDialog.Title>
      <AlertDialog.Description>{description}</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel disabled={c.bulkRunning}>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" disabled={c.bulkRunning} onclick={() => void c.confirmBulk()}>
        {#if c.bulkRunning}
          <LoaderCircle class="size-4 animate-spin" />
        {/if}
        {confirmLabel}
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
