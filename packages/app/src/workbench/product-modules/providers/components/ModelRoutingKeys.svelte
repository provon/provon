<script lang="ts">
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { Input } from '$lib/components/ui/input';
  import type { ModelKeyDraft } from './model-dialog-view';

  let {
    drafts,
    upstreamPlaceholder = 'Same as gateway model id',
    disabled = false,
    emptyHint = 'Every ready key already maps this model.',
  }: {
    drafts: ModelKeyDraft[];
    upstreamPlaceholder?: string;
    disabled?: boolean;
    emptyHint?: string;
  } = $props();
</script>

<div class="divide-y overflow-hidden rounded-xl border border-border/60 bg-card">
  {#each drafts as draft (draft.keyId)}
    <div>
      <div class="flex items-center gap-2.5 px-2.5 py-2">
        <Checkbox
          checked={draft.selected}
          disabled={disabled}
          aria-label={`Route this model through ${draft.keyName}`}
          onCheckedChange={(checked) => {
            draft.selected = Boolean(checked);
          }}
        />
        <span class="min-w-0 flex-1 truncate text-label">{draft.keyName}</span>
        {#if !draft.ready}
          <span
            class="shrink-0 rounded-full bg-warning/10 px-2 py-0.5 text-micro font-medium text-warning"
            title="This key is disabled or has no stored secret. Enable it in the provider keys panel."
          >
            Key unavailable
          </span>
        {/if}
      </div>
      {#if draft.selected}
        <div class="space-y-2 border-t border-border/40 bg-muted/30 px-2.5 py-2.5 pl-9">
          <div class="space-y-1.5">
            <label class="text-caption font-medium text-muted-foreground" for="model-upstream-{draft.keyId}">
              Upstream model id
            </label>
            <Input
              id="model-upstream-{draft.keyId}"
              bind:value={draft.upstreamModelId}
              disabled={disabled}
              class="h-8 font-mono text-label"
              placeholder={upstreamPlaceholder}
            />
          </div>
          <label class="flex cursor-pointer items-center gap-2 text-caption text-foreground">
            <Checkbox
              checked={draft.enabled}
              disabled={disabled}
              onCheckedChange={(checked) => {
                draft.enabled = Boolean(checked);
              }}
            />
            Enabled for routing
          </label>
        </div>
      {/if}
    </div>
  {:else}
    <p class="px-2.5 py-2 text-caption text-muted-foreground">{emptyHint}</p>
  {/each}
</div>
