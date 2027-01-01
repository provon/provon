<script lang="ts">
  import { toast } from 'svelte-sonner';
  import { Button } from '$lib/components/ui/button';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Select from '$lib/components/ui/select';
  import { apiClient } from '$lib/api/browser-client';
  import { deleteGatewayProviderKeyModelBinding } from '$lib/api/gateway';
  import type { ModelBindingTarget } from './model-row-bindings';

  let {
    organizationId,
    modelLabel,
    targets,
    onClose,
    onDeleted,
  }: {
    organizationId: string;
    modelLabel: string;
    targets: readonly ModelBindingTarget[];
    onClose: () => void;
    onDeleted?: () => void | Promise<void>;
  } = $props();

  let selectedKeyId = $state('');
  let deleting = $state(false);
  let error = $state<string | null>(null);
  let hydrated = false;

  $effect(() => {
    const first = targets[0];
    if (!first || hydrated) return;
    hydrated = true;
    selectedKeyId = first.keyId;
  });

  const selectedTarget = $derived(
    targets.find((target) => target.keyId === selectedKeyId) ?? targets[0] ?? null,
  );

  async function handleDelete(): Promise<void> {
    const target = selectedTarget;
    if (!target || deleting) return;
    deleting = true;
    error = null;
    try {
      const client = apiClient.withOrganization(organizationId);
      await deleteGatewayProviderKeyModelBinding(client, target.keyId, target.bindingId);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not remove model.';
      deleting = false;
      return;
    }
    // The deletion is committed: close immediately and keep a post-delete
    // refresh failure separate from the mutation result.
    toast.success('Model removed');
    deleting = false;
    onClose();
    void Promise.resolve(onDeleted?.()).catch(() => {
      toast.warning('Model removed, but the model list could not be refreshed.');
    });
  }
</script>

<AlertDialog.Root open onOpenChange={(open) => { if (!open && !deleting) onClose(); }}>
  <AlertDialog.Content class="w-[min(480px,calc(100vw-32px))]">
    <AlertDialog.Header>
      <AlertDialog.Title>Remove model?</AlertDialog.Title>
      <AlertDialog.Description>
        This removes the routing binding for <span class="font-mono">{modelLabel}</span>. The model
        remains in the provider catalog and can be added again.
      </AlertDialog.Description>
    </AlertDialog.Header>

    <div class="space-y-3">
      {#if targets.length > 1}
        <div class="space-y-1.5">
          <label for="delete-model-key" class="text-label font-medium">Provider key</label>
          <Select.Root type="single" bind:value={selectedKeyId}>
            <Select.Trigger id="delete-model-key" class="h-9 w-full text-label">
              {selectedTarget?.keyName ?? 'Select key'}
            </Select.Trigger>
            <Select.Content>
              {#each targets as target (target.bindingId)}
                <Select.Item value={target.keyId}>{target.keyName}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      {:else if selectedTarget}
        <p class="rounded-xl border border-border/60 bg-muted/40 px-3 py-2 text-caption text-muted-foreground">
          Key: <span class="font-medium text-foreground">{selectedTarget.keyName}</span>
        </p>
      {/if}

      {#if error}
        <p class="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-caption text-destructive">
          {error}
        </p>
      {/if}
    </div>

    <AlertDialog.Footer>
      <Button type="button" variant="outline" onclick={onClose} disabled={deleting}>Cancel</Button>
      <Button
        type="button"
        variant="destructive"
        onclick={() => void handleDelete()}
        disabled={deleting || !selectedTarget}
      >
        {deleting ? 'Removing…' : 'Remove model'}
      </Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
