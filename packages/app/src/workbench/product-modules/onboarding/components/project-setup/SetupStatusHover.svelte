<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import {
    SETUP_CHECK_STATUS_LABEL,
    setupCheckTone,
    setupStatusSummary,
    type SetupCheck,
    type SetupCheckStatus,
  } from './setup-status';

  let {
    checks,
    hint,
    children,
  }: {
    checks: SetupCheck[];
    hint?: string;
    children?: Snippet;
  } = $props();

  const tone = $derived(setupCheckTone(checks));
  const summary = $derived(setupStatusSummary(checks));

  function dotClass(status: SetupCheckStatus): string {
    if (status === 'missing') return 'bg-warning';
    if (status === 'ready') return 'bg-success';
    return 'bg-muted-foreground/40';
  }
</script>

<HoverCard.Root openDelay={120} closeDelay={160}>
  <HoverCard.Trigger
    class="inline-flex size-4 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    aria-label={`Setup status: ${summary}`}
  >
    <span class={`size-1.5 rounded-full ${dotClass(tone)}`} aria-hidden="true"></span>
  </HoverCard.Trigger>
  <HoverCard.Content
    side="bottom"
    align="start"
    sideOffset={6}
    class="z-(--z-shell-overlay) w-[min(26rem,calc(100vw-2rem))] rounded-md border-border p-3 shadow-md"
  >
    <div class="space-y-1.5">
      {#each checks as check (check.id)}
        <div class="flex items-center justify-between gap-3">
          <div
            class="inline-flex min-w-0 items-center gap-1.5 text-caption leading-none text-foreground"
          >
            <span class={`size-1.5 shrink-0 rounded-full ${dotClass(check.status)}`}></span>
            <span class="font-medium">{check.label}</span>
            <span class="text-muted-foreground">{SETUP_CHECK_STATUS_LABEL[check.status]}</span>
          </div>
          {#if check.action}
            <a
              href={check.action.href}
              class="inline-flex items-center gap-1 text-caption font-medium leading-none text-muted-foreground no-underline hover:text-foreground"
            >
              {check.action.label}
              <ChevronRight class="size-3" />
            </a>
          {/if}
        </div>
      {/each}
    </div>
    {@render children?.()}
    {#if hint}
      <p class="mt-2 text-caption leading-4 text-muted-foreground">{hint}</p>
    {/if}
  </HoverCard.Content>
</HoverCard.Root>
