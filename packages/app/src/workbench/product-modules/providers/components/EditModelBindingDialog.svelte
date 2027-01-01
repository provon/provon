<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import type { GatewayProviderOption, GatewayModelOption } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import type { ModelInventoryRow } from './models-inventory-view';
  import type { ModelBindingTarget } from './model-row-bindings';
  import type { GatewayProviderFamily } from '../provider-family';
  import ModelDetailsForm from './ModelDetailsForm.svelte';

  let {
    organizationId,
    organizationSlug,
    option,
    targets,
    keys,
    providers = [],
    rows = [],
    models = [],
    family = 'chat',
    onClose,
    onSaved,
  }: {
    organizationId: string;
    organizationSlug: string;
    option: GatewayModelOption;
    targets: readonly ModelBindingTarget[];
    keys: readonly GatewayProviderKeyManagementRecord[];
    providers?: readonly GatewayProviderOption[];
    rows?: readonly ModelInventoryRow[];
    models?: readonly ModelPrice[];
    family?: GatewayProviderFamily;
    onClose: () => void;
    onSaved?: () => void | Promise<void>;
  } = $props();
</script>

<Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
  <Dialog.Content
    showCloseButton={false}
    overlayClass="bg-foreground/30 supports-backdrop-filter:backdrop-blur-sm"
    class="z-(--z-popover) flex h-[min(700px,calc(100dvh-32px))] w-[min(720px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
  >
    <Dialog.Header class="flex shrink-0 flex-row items-start justify-between gap-4 px-6 pb-3 pt-6">
      <div class="min-w-0">
        <Dialog.Title class="text-title-lg font-medium tracking-tight-title">Edit model</Dialog.Title>
        <Dialog.Description class="mt-1 text-body text-muted-foreground">
          Update routing, upstream mapping and pricing for <span class="font-mono">{option.value}</span>.
        </Dialog.Description>
      </div>
      <Button variant="ghost" size="icon-sm" class="shrink-0 rounded-full" aria-label="Close" onclick={onClose}>
        <span aria-hidden="true">✕</span>
      </Button>
    </Dialog.Header>

    <ModelDetailsForm
      mode="edit"
      {organizationId}
      {organizationSlug}
      {providers}
      {models}
      {keys}
      {rows}
      {family}
      {option}
      {targets}
      {onClose}
      {onSaved}
    />
  </Dialog.Content>
</Dialog.Root>
