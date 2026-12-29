<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Cpu from '@lucide/svelte/icons/cpu';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import type { GuardrailRulesController } from './guardrail-rules-controller.svelte';
  import GuardrailMenuItems from './GuardrailMenuItems.svelte';

  let { c }: { c: GuardrailRulesController } = $props();
</script>

<Tooltip.Provider delayDuration={200}>
  <div class="flex min-w-0 items-center gap-1">
    {#if c.guardrailsSubmitting}
      <LoaderCircle class="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Saving guardrails" />
    {/if}
    {#if c.hitsError}
      <span class="shrink-0 text-destructive" title={c.hitsError} aria-label="Guardrail hits unavailable">
        <CircleAlert class="size-3.5" />
      </span>
    {/if}

    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <ToolbarChip
            {...props}
            label="Models"
            priority="normal"
            fitContent
            alert={c.modelButtonGap}
            aria-label={c.modelButtonAriaLabel}
            onclick={() => c.openModelSettings()}
          >
            {#snippet icon()}
              {#if c.modelAvatars.length === 0}
                <Cpu class="size-3.5 shrink-0" />
              {:else}
                <span class="flex items-center" aria-hidden="true">
                  {#each c.modelAvatars.slice(0, 2) as avatar, index (avatar.key)}
                    <span
                      class="flex size-4 items-center justify-center rounded-sm bg-background ring-2 ring-background {index > 0
                        ? '-ml-1.5'
                        : ''}"
                    >
                      {#if avatar.iconHref}
                        <img src={avatar.iconHref} alt="" class="size-3.5 object-contain" />
                      {:else}
                        <Cpu class="size-3 text-muted-foreground" />
                      {/if}
                    </span>
                  {/each}
                  {#if c.modelStack.length > 2}
                    <span class="ml-0.5 text-micro font-semibold text-muted-foreground">
                      +{c.modelStack.length - 2}
                    </span>
                  {/if}
                </span>
              {/if}
            {/snippet}
          </ToolbarChip>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" sideOffset={6} class="z-(--z-popover) max-w-72">
        <span class="flex flex-col gap-1">
          <span class="flex items-center gap-1.5">
            <span
              class={cn(
                'size-1.5 shrink-0 rounded-full',
                c.modelTooltip.tone === 'success' && 'bg-success',
                c.modelTooltip.tone === 'warning' && 'bg-warning',
                c.modelTooltip.tone === 'neutral' && 'bg-background/50',
              )}
              aria-hidden="true"
            ></span>
            <span class="font-medium">{c.modelTooltip.title}</span>
          </span>
          {#each c.modelTooltip.lines as line}
            <span class="text-background/70">{line}</span>
          {/each}
        </span>
      </Tooltip.Content>
    </Tooltip.Root>

    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button {...props} variant="ghost" size="icon-lg" class="text-muted-foreground hover:text-foreground" aria-label="More guardrail actions">
            <MoreHorizontal class="size-3.5" />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" class="z-(--z-popover) w-52">
        <GuardrailMenuItems {c} />
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </div>
</Tooltip.Provider>
