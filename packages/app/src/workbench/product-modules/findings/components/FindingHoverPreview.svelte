<script lang="ts">
  import { Badge } from '$lib/components/ui/badge';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { findingActionState } from './finding-actions';
  import { findingObservationRoleBadge } from './finding-causal-model';
  import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
  import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';
  import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
  import BadgeCheck from '@lucide/svelte/icons/badge-check';
  import Check from '@lucide/svelte/icons/check';
  import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
  import Lightbulb from '@lucide/svelte/icons/lightbulb';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import Repeat from '@lucide/svelte/icons/repeat';
  import X from '@lucide/svelte/icons/x';

  let {
    finding,
    connectedProviderKinds = new Set<FindingWorkItemProvider>(),
    busy = false,
    onConfirm,
    onDismiss,
    onResolve,
    onReopen,
    onActionPerformed,
  }: {
    finding: Finding;
    connectedProviderKinds?: ReadonlySet<FindingWorkItemProvider>;
    busy?: boolean;
    onConfirm: (finding: Finding) => void | Promise<void>;
    onDismiss: (finding: Finding) => void | Promise<void>;
    onResolve: (finding: Finding) => void | Promise<void>;
    onReopen: (finding: Finding) => void | Promise<void>;
    /** Invoked after an action button is pressed so the host can dismiss the preview. */
    onActionPerformed?: () => void;
  } = $props();

  const actions = $derived(findingActionState(finding, connectedProviderKinds));
  const workItem = $derived(finding.workItem);
  const causalBadge = $derived(findingObservationRoleBadge(finding.observationRole));

  // Mirrors the right-side triage cluster of FindingDetailView: resolution
  // transition, dismiss, confirm. Work-item handoff stays in the detail view.
  const resolutionAction = $derived<
    | { kind: 'resolve'; label: string; icon: typeof Check }
    | { kind: 'reopen'; label: string; icon: typeof Repeat }
    | null
  >(
    finding.resolutionStatus === 'awaiting_verification'
      ? { kind: 'resolve', label: 'Verify fix', icon: Check }
      : actions.canResolveManually && !workItem
        ? { kind: 'resolve', label: 'Verify fixed manually', icon: ClipboardCheck }
        : finding.resolutionStatus === 'resolved' && !workItem
          ? { kind: 'reopen', label: 'Reopen issue', icon: Repeat }
          : null,
  );

  function dispatch(action: () => void | Promise<void>): void {
    void action();
    onActionPerformed?.();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions - preview interactions must not activate the table row behind the popover. -->
<div
  class="flex max-h-[min(36rem,calc(var(--bits-link-preview-content-available-height)-2px))] w-[min(32rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground"
  onclick={(event) => event.stopPropagation()}
  onkeydown={(event) => event.stopPropagation()}
>
  <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 [scrollbar-gutter:stable]">
    <div class="flex flex-col gap-2">
    {#if causalBadge}
      <div class="flex items-center gap-2">
        <span class="min-w-0 truncate text-label font-semibold text-foreground">
          {finding.title || 'Untitled finding'}
        </span>
        <Badge variant={causalBadge.variant} class="h-4 shrink-0 px-1.5 text-micro">
          {causalBadge.label}
        </Badge>
      </div>
    {/if}
    {#if finding.summary}
      <div class="flex gap-2.5 rounded-md border border-border/40 bg-muted/10 p-3">
        <MessageSquare class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div class="min-w-0 flex-1">
          <div class="text-label font-semibold text-foreground">What happened</div>
          <p class="m-0 mt-1 text-label leading-relaxed text-muted-foreground">
            {finding.summary}
          </p>
        </div>
      </div>
    {/if}

    {#if finding.rootCauseSummary}
      <div class="flex gap-2.5 rounded-md border border-border/40 bg-muted/10 p-3">
        <AlertTriangle class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <div class="text-label font-semibold text-foreground">Why this is happening</div>
          <p class="m-0 mt-1 text-label leading-relaxed text-muted-foreground">
            {finding.rootCauseSummary}
          </p>
        </div>
      </div>
    {/if}

    {#if finding.suggestedFix}
      <div class="flex gap-2.5 rounded-md border border-border/40 bg-muted/10 p-3">
        <Lightbulb class="mt-0.5 size-4 shrink-0 text-success" />
        <div class="min-w-0 flex-1">
          <div class="text-label font-semibold text-foreground">Recommended next step</div>
          <p class="m-0 mt-1 text-label leading-relaxed text-muted-foreground">
            {finding.suggestedFix}
          </p>
        </div>
      </div>
    {/if}

    {#if !finding.summary && !finding.rootCauseSummary && !finding.suggestedFix}
      <div class="rounded-md border border-border/40 bg-muted/10 p-3 text-label text-muted-foreground">
        No additional details available for this finding.
      </div>
    {/if}
    </div>
  </div>

  <!-- Single-line footer: meta (truncates) + compact icon triage actions -->
  <div class="flex shrink-0 items-center gap-2 border-t border-border/50 bg-popover px-3 py-2">
    <div
      class="flex min-w-0 flex-1 items-center gap-3 overflow-hidden text-micro text-muted-foreground tabular-nums"
    >
      <span class="shrink-0 whitespace-nowrap">
        {Math.round(finding.diagnosticConfidence * 100)}% confidence
      </span>
    </div>

    <div class="flex shrink-0 items-center gap-0.5">
      {#if resolutionAction}
        {@const ResolutionIcon = resolutionAction.icon}
        <Tooltip.Provider delayDuration={150}>
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  aria-label={resolutionAction.label}
                  disabled={busy}
                  onclick={() =>
                    dispatch(() =>
                      resolutionAction.kind === 'reopen'
                        ? onReopen(finding)
                        : onResolve(finding),
                    )}
                >
                  {#if busy}
                    <LoaderCircle class="size-3.5 animate-spin" />
                  {:else}
                    <ResolutionIcon class="size-3.5" />
                  {/if}
                </button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="top" class="text-caption">{resolutionAction.label}</Tooltip.Content>
          </Tooltip.Root>
        </Tooltip.Provider>
      {/if}

      {#if actions.canDismiss}
        <Tooltip.Provider delayDuration={150}>
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  aria-label="Ignore Finding"
                  disabled={busy}
                  onclick={() => dispatch(() => onDismiss(finding))}
                >
                  <X class="size-3.5" />
                </button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="top" class="text-caption">Ignore</Tooltip.Content>
          </Tooltip.Root>
        </Tooltip.Provider>
      {/if}

      {#if finding.reviewStatus !== 'confirmed'}
        <Tooltip.Provider delayDuration={150}>
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-success/10 hover:text-success focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                  aria-label={`Confirm ${finding.title} as a real issue`}
                  disabled={busy}
                  onclick={() => dispatch(() => onConfirm(finding))}
                >
                  {#if busy}
                    <LoaderCircle class="size-3.5 animate-spin" />
                  {:else}
                    <BadgeCheck class="size-3.5" />
                  {/if}
                </button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="top" class="text-caption">Confirm issue</Tooltip.Content>
          </Tooltip.Root>
        </Tooltip.Provider>
      {/if}
    </div>
  </div>
</div>
