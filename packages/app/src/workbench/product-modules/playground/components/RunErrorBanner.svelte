<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import AlertCircle from '@lucide/svelte/icons/alert-circle';
  import X from '@lucide/svelte/icons/x';

  let {
    error,
    onRetry,
    onDismiss,
  }: {
    error: string | null | undefined;
    onRetry: () => void;
    onDismiss: () => void;
  } = $props();
</script>

{#if error}
  <div
    class="flex items-start gap-2 bg-destructive/10 px-3 py-2 text-body text-destructive"
    role="alert"
  >
    <AlertCircle class="mt-0.5 size-3.5 shrink-0" />
    <span class="flex-1 break-words">{error}</span>
    <div class="flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="sm"
        class="h-6 px-1.5 text-caption text-destructive"
        onclick={onRetry}
      >
        Retry
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="size-6 text-destructive"
        aria-label="Dismiss error"
        onclick={onDismiss}
      >
        <X class="size-3.5" />
      </Button>
    </div>
  </div>
{/if}
