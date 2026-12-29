<script lang="ts">
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import type { McpAccessPolicy } from '@provon/mcp/policies';
  import Ban from '@lucide/svelte/icons/ban';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import {
    mcpActionLabel,
    mcpEffectBadge,
    mcpPolicyScopeLabel,
    mcpPrincipalDescription,
    mcpToneDotClass,
  } from '../mcp-view-model';

  let {
    policies,
    canDelete = true,
    onDelete,
  }: {
    policies: McpAccessPolicy[];
    canDelete?: boolean;
    onDelete: (policy: McpAccessPolicy) => void;
  } = $props();
</script>

<div class="grid gap-2">
  {#each policies as policy (policy.id)}
    {@const effect = mcpEffectBadge(policy.effect)}
    {@const allow = policy.effect === 'allow'}
    <div class="flex items-center gap-3 rounded-2xl border border-border/60 p-2.5 pl-3 transition-colors hover:bg-card">
      <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        {#if allow}
          <ShieldCheck class="size-4" />
        {:else}
          <Ban class="size-4" />
        {/if}
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex min-w-0 items-center gap-2">
          <span class="inline-flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
            <span class={cn('size-1.5 rounded-full', mcpToneDotClass(effect.tone))}></span>
            {effect.label}
          </span>
          <span class="truncate text-subhead font-medium">
            {mcpPrincipalDescription(policy.principal)}
          </span>
        </div>
        <p class="mt-0.5 truncate text-label text-muted-foreground">
          {mcpPolicyScopeLabel(policy)}
          · {policy.actions.map((action) => mcpActionLabel(action)).join(', ')}
        </p>
      </div>

      {#if canDelete}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
                aria-label={`More actions for ${effect.label} rule for ${policy.principal.ref}`}
              >
                <MoreHorizontal class="size-4" />
              </button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="z-(--z-popover) w-40">
            <DropdownMenu.Item
              variant="destructive"
              class="cursor-pointer gap-2 text-label text-destructive"
              onclick={() => onDelete(policy)}
            >
              <Trash2 class="size-3.5" />
              Delete rule
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
    </div>
  {/each}
</div>
