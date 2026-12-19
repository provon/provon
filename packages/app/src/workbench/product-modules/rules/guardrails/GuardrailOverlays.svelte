<script lang="ts">
  import GuardrailTestPanel from '../../guardrails/components/GuardrailTestPanel.svelte';
  import GuardrailImportDialog from '../../guardrails/components/GuardrailImportDialog.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Button } from '$lib/components/ui/button';
  import type { GuardrailRulesController } from './guardrail-rules-controller.svelte';

  let { c }: { c: GuardrailRulesController } = $props();
</script>

{#if c.activeSheet === 'test'}
  <ResizableDetailDrawer
    onClose={c.closeTestDrawer}
    hideCloseButton
    initialFocus="content"
    initialWidth={416}
    minWidth={360}
    resizeHandleLabel="Resize guardrail test panel"
  >
    <GuardrailTestPanel
      projectId={c.projectId}
      draft={c.currentProfile()}
      focusRuleId={c.testFocusRule}
      onClearFocus={() => c.clearTestFocus()}
      onConfigureModels={() => c.openModelSettings()}
      onClose={c.closeTestDrawer}
    />
  </ResizableDetailDrawer>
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
  <AlertDialog.Content>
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
