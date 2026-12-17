<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import { Button } from '$lib/components/ui/button';
  import { canRevertRuleSave, canRetryRuleSave, type RuleSaveState } from './rule-save-state';

  /**
   * Compact per-card persistence footer. Renders nothing in the clean phase so
   * settled cards stay quiet; dirty/saving/saved/error are visible exactly on
   * the card the user is editing.
   */
  let {
    state,
    onRevert,
    onRetry,
  }: {
    state: RuleSaveState;
    onRevert?: () => void;
    onRetry?: () => void;
  } = $props();
</script>

{#if state.phase !== 'clean'}
  <div
    class="mt-2 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/60 px-1 pt-2"
    role="status"
    aria-live="polite"
  >
    <p
      class="flex min-w-0 items-center gap-1.5 text-micro font-medium {state.phase === 'saving' ||
      state.phase === 'dirty'
        ? 'text-muted-foreground'
        : state.phase === 'saved'
          ? 'text-success'
          : 'text-destructive'}"
    >
      {#if state.phase === 'saving'}
        <LoaderCircle class="size-3.5 shrink-0 animate-spin" />
        Saving…
      {:else if state.phase === 'saved'}
        <Check class="size-3.5 shrink-0" />
        Saved
      {:else if state.phase === 'dirty'}
        <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
        Unsaved changes
      {:else}
        <CircleAlert class="size-3.5 shrink-0" />
        <span class="truncate">{state.error ?? "Couldn't save changes."}</span>
      {/if}
    </p>

    <div class="flex shrink-0 items-center gap-1">
      {#if canRetryRuleSave(state)}
        <Button type="button" variant="outline" size="sm" class="h-7" onclick={onRetry}>
          Retry
        </Button>
      {/if}
      {#if canRevertRuleSave(state)}
        <Button type="button" variant="ghost" size="sm" class="h-7" onclick={onRevert}>
          <RotateCcw class="size-3" />
          Revert
        </Button>
      {/if}
    </div>
  </div>
{/if}
