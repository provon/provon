<script lang="ts">
  import Pencil from '@lucide/svelte/icons/pencil';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import { Button } from '$lib/components/ui/button';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import { findModelBindingTargets, type ModelBindingTarget } from './model-row-bindings';

  let {
    option,
    providerKeys,
    onEdit,
    onDelete,
  }: {
    option: GatewayModelOption;
    providerKeys: readonly GatewayProviderKeyManagementRecord[];
    onEdit: (targets: ModelBindingTarget[]) => void;
    onDelete: (targets: ModelBindingTarget[]) => void;
  } = $props();

  const targets = $derived(findModelBindingTargets(providerKeys, option));
</script>

{#if targets.length > 0}
  <div
    class="relative z-10 flex shrink-0 items-center gap-0.5 opacity-100 transition-all duration-150 ease-out md:pointer-events-none md:translate-x-1 md:opacity-0 md:group-hover:pointer-events-auto md:group-hover:translate-x-0 md:group-hover:opacity-100 md:group-focus-within:pointer-events-auto md:group-focus-within:translate-x-0 md:group-focus-within:opacity-100"
  >
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="size-7 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
      title="Edit model mapping"
      aria-label={`Edit ${option.modelLabel ?? option.value}`}
      onclick={() => onEdit(targets)}
    >
      <Pencil class="size-3.5" />
    </Button>
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="size-7 rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      title="Remove model"
      aria-label={`Remove ${option.modelLabel ?? option.value}`}
      onclick={() => onDelete(targets)}
    >
      <Trash2 class="size-3.5" />
    </Button>
  </div>
{/if}
