<script lang="ts">
  import GuardrailTestPanel from '../../guardrails/components/GuardrailTestPanel.svelte';
  import GuardrailImportDialog from '../../guardrails/components/GuardrailImportDialog.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import type { EnforceRulesController } from './enforce-rules-controller.svelte';

  let { c }: { c: EnforceRulesController } = $props();
</script>

{#if c.testDialogOpen}
  <Dialog.Root
    open={true}
    onOpenChange={(open) => {
      if (!open) c.closeRuleTest();
    }}
  >
    <Dialog.Content
      showCloseButton={false}
      class="z-(--z-popover) flex h-[min(720px,calc(100dvh-64px))] w-[min(560px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
    >
      <GuardrailTestPanel
        organizationId={c.organizationId}
        draft={c.currentProfile()}
        focusRuleId={c.testFocusRule}
        onClearFocus={() => c.clearTestFocus()}
        onConfigureModels={() => c.openModelSettings()}
        onClose={c.closeRuleTest}
      />
    </Dialog.Content>
  </Dialog.Root>
{/if}

<GuardrailImportDialog
  open={c.importOpen}
  currentProfile={c.currentProfile()}
  modelOptions={c.modelOptions}
  applying={c.applyingProfile}
  onApply={c.replaceProfile}
  onClose={() => c.closeImport()}
/>

<AlertDialog.Root
  open={c.removeTarget !== null}
  onOpenChange={(open) => {
    if (!open) c.closeRemove();
  }}
>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Remove "{c.removeTarget?.label}"?</AlertDialog.Title>
      <AlertDialog.Description>
        Its configuration will be deleted. Match history stays in traces.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
      <Button variant="destructive" onclick={c.confirmRemove}>Remove</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
