<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Label } from '$lib/components/ui/label';
  import * as Popover from '$lib/components/ui/popover';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import Plus from '@lucide/svelte/icons/plus';
  import Loader2 from '@lucide/svelte/icons/loader-2';

  /**
   * Add-model control for the comparison toolbar. The model is chosen
   * explicitly before the column exists, so a new column never appears with a
   * model the user did not pick and then has to be switched by hand.
   */
  let {
    modelOptions,
    disabled = false,
    disabledReason = null,
    creating = false,
    triggerVariant = 'ghost',
    triggerClass = 'h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground',
    onAdd,
  }: {
    modelOptions: GatewayModelOption[];
    disabled?: boolean;
    disabledReason?: string | null;
    creating?: boolean;
    triggerVariant?: 'default' | 'ghost' | 'outline';
    triggerClass?: string;
    onAdd: (model: string) => void;
  } = $props();

  let open = $state(false);
  let model = $state('');

  const readyOptions = $derived(modelOptions.filter((option) => option.status === 'ready'));
  const unavailable = $derived(readyOptions.length === 0);
  const reason = $derived(
    disabledReason ?? (unavailable ? 'No runnable models in this project' : null),
  );

  function handleOpenChange(next: boolean): void {
    open = next;
    if (next) {
      model = readyOptions[0]?.value ?? '';
    }
  }

  function confirm(): void {
    if (!model) return;
    onAdd(model);
    open = false;
  }
</script>

<Popover.Root {open} onOpenChange={handleOpenChange}>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant={triggerVariant}
        size="sm"
        class={triggerClass}
        disabled={disabled || unavailable || creating}
        title={reason ?? undefined}
      >
        {#if creating}
          <Loader2 class="size-3.5 animate-spin" />
        {:else}
          <Plus class="size-3.5" />
        {/if}
        <span class="font-medium">Add model</span>
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" class="w-80 p-3">
    <div class="space-y-2">
      <Label class="text-caption font-medium text-muted-foreground">Model</Label>
      <ModelSelect value={model} options={modelOptions} onValueChange={(value) => (model = value)} />
      <div class="flex justify-end gap-1.5 pt-1">
        <Button variant="ghost" size="sm" onclick={() => (open = false)}>Cancel</Button>
        <Button size="sm" disabled={!model} onclick={confirm}>Add</Button>
      </div>
    </div>
  </Popover.Content>
</Popover.Root>
