<script lang="ts">
  import type { Snippet } from 'svelte';
  import Save from '@lucide/svelte/icons/save';
  import { Button } from '$lib/components/ui/button';

  let { dirty, pending = false, disabled = false, type = 'submit', onclick, children } = $props<{
    dirty: boolean;
    pending?: boolean;
    disabled?: boolean;
    type?: 'button' | 'submit';
    onclick?: () => void;
    children?: Snippet;
  }>();
</script>

<div class="flex flex-wrap items-center justify-between gap-3 pt-1">
  <p class="text-label text-muted-foreground" role="status" aria-live="polite">
    {dirty ? 'Unsaved changes' : 'No unsaved changes'}
  </p>
  <Button {type} disabled={!dirty || disabled || pending} aria-busy={pending} {onclick}>
    <Save class="size-4" aria-hidden="true" />
    {#if children}{@render children()}{:else}Save changes{/if}
  </Button>
</div>
