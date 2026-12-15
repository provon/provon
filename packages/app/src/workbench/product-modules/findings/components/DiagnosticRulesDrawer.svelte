<script lang="ts">
  import { apiClient } from '$lib/api/browser-client';
  import {
    enqueueDiagnosticRuleBackfill,
    setDiagnosticRuleEnabled,
    updateDiagnosticRuleConfiguration,
  } from '$lib/api/diagnostics';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import BackfillDialog, {
    type BackfillDialogSubmission,
  } from '$lib/components/ui/backfill-dialog/BackfillDialog.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import type {
    DiagnosticRule,
    DiagnosticRuleConfiguration,
  } from '@provon/diagnostics/rules/definitions';
  import Radar from '@lucide/svelte/icons/radar';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import DiagnosticRuleCard from './DiagnosticRuleCard.svelte';

  let {
    initialRules,
    modelOptions,
  }: {
    initialRules: DiagnosticRule[];
    modelOptions: GatewayModelOption[];
  } = $props();

  let rules = $state<DiagnosticRule[]>(untrack(() => initialRules));
  let backfillRule = $state<DiagnosticRule | null>(null);
  let backfillDialogOpen = $state(false);

  type TooltipHoverProps = {
    onpointerenter?: (event: PointerEvent) => void;
    onpointerleave?: (event: PointerEvent) => void;
  };
  let drawerOpen = $state(false);
  let tooltipOpen = $state(false);
  let triggerHovered = $state(false);
  let triggerEl: HTMLElement | null = null;
  let lastPointer: { x: number; y: number } | null = null;

  // Track the pointer at window level so the reopen check survives the layer
  // marking the trigger pointer-events:none while the drawer is open.
  $effect(() => {
    const track = (event: PointerEvent) => {
      lastPointer = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener('pointermove', track, true);
    return () => window.removeEventListener('pointermove', track, true);
  });

  function pointerIsOverTrigger(): boolean {
    if (triggerHovered) return true;
    if (!triggerEl || !lastPointer) return false;
    const rect = triggerEl.getBoundingClientRect();
    return (
      lastPointer.x >= rect.left &&
      lastPointer.x <= rect.right &&
      lastPointer.y >= rect.top &&
      lastPointer.y <= rect.bottom
    );
  }

  // Reopen the hover tooltip deterministically when the drawer is dismissed
  // while the pointer is parked on the button.
  $effect(() => {
    if (!drawerOpen && pointerIsOverTrigger()) tooltipOpen = true;
  });

  $effect(() => {
    const nextRules = initialRules;
    untrack(() => {
      rules = nextRules;
    });
  });

  const enabledCount = $derived(rules.filter((rule) => rule.status === 'enabled').length);
  const allPaused = $derived(rules.length > 0 && enabledCount === 0);

  async function toggleRule(rule: DiagnosticRule, enabled: boolean): Promise<void> {
    try {
      replaceRule(await setDiagnosticRuleEnabled(apiClient, rule.id, enabled));
      toast.success(enabled ? 'Rule enabled' : 'Rule disabled');
    } catch (error) {
      toast.error('Failed to update rule', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function saveRuleConfiguration(
    rule: DiagnosticRule,
    configuration: DiagnosticRuleConfiguration,
  ): Promise<DiagnosticRule | null> {
    try {
      const updated = await updateDiagnosticRuleConfiguration(apiClient, rule.id, configuration);
      replaceRule(updated);
      toast.success('Rule configuration saved');
      return updated;
    } catch (error) {
      toast.error('Failed to save rule configuration', {
        description: error instanceof Error ? error.message : undefined,
      });
      return null;
    }
  }

  function requestBackfill(rule: DiagnosticRule): void {
    if (rule.status !== 'enabled') return;
    backfillRule = rule;
    backfillDialogOpen = true;
  }

  async function submitBackfill(input: BackfillDialogSubmission): Promise<void> {
    const rule = backfillRule;
    if (!rule) return;
    try {
      const result = await enqueueDiagnosticRuleBackfill(apiClient, rule.id, {
        startMs: input.startMs,
        endMs: input.endMs,
        maxConversations: input.maxConversations,
      });
      toast.success('Historical scan queued', {
        description: result.scheduled
          ? `Past conversations will be scanned in the background for "${input.rangeLabel.toLowerCase()}" (up to ${result.maxConversations.toLocaleString()}).`
          : 'This scan request is already queued.',
      });
    } catch (error) {
      toast.error('Failed to queue historical scan', {
        description: error instanceof Error ? error.message : undefined,
      });
      throw error;
    }
  }

  function replaceRule(updated: DiagnosticRule): void {
    rules = rules.map((rule) => (rule.id === updated.id ? updated : rule));
  }
</script>

<Tooltip.Root
  open={tooltipOpen && !drawerOpen}
  onOpenChange={(next) => (tooltipOpen = next)}
  disableCloseOnTriggerClick
>
  <Tooltip.Trigger>
    {#snippet child({ props: tooltipProps })}
      {@const tooltipHover = tooltipProps as TooltipHoverProps}
      <ToolbarChip
        {...tooltipProps}
        label="Rules"
        priority="normal"
        count={rules.length > 0 ? enabledCount : null}
        countTone={allPaused ? 'warning' : 'muted'}
        class="mr-1 shrink-0 {allPaused ? 'text-warning hover:text-warning' : ''}"
        aria-label={`Diagnostic rules: ${enabledCount} of ${rules.length} active`}
        aria-haspopup="dialog"
        aria-expanded={drawerOpen}
        onclick={() => (drawerOpen = true)}
        onpointerenter={(event) => {
          tooltipHover.onpointerenter?.(event);
          triggerEl = event.currentTarget as HTMLElement;
          triggerHovered = true;
        }}
        onpointerleave={(event) => {
          tooltipHover.onpointerleave?.(event);
          triggerHovered = false;
        }}
      >
        {#snippet icon()}
          <Radar class="size-3.5" />
        {/snippet}
      </ToolbarChip>
    {/snippet}
  </Tooltip.Trigger>
  <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
    Diagnostic rules · {enabledCount}/{rules.length} active
  </Tooltip.Content>
</Tooltip.Root>

{#if drawerOpen}
  <ResizableDetailDrawer
    onClose={() => (drawerOpen = false)}
    initialFocus="content"
    initialWidth={540}
    minWidth={440}
    resizeHandleLabel="Resize diagnostic rules drawer"
  >
    <div class="flex min-h-0 flex-1 flex-col">
      <header class="shrink-0 px-4 pb-3 pt-4 pr-12">
        <h2 class="text-title-lg font-medium text-foreground">Diagnostic rules</h2>
        <p class="mt-0.5 text-label text-muted-foreground">
          {enabledCount} of {rules.length} active · tune detection thresholds and review models.
        </p>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
        <div class="space-y-3">
          {#each rules as rule (rule.id)}
            <DiagnosticRuleCard
              {rule}
              {modelOptions}
              onToggleEnabled={toggleRule}
              onSave={saveRuleConfiguration}
              onBackfill={requestBackfill}
            />
          {/each}
        </div>
      </div>
    </div>
  </ResizableDetailDrawer>
{/if}

<BackfillDialog
  bind:open={backfillDialogOpen}
  targetName={backfillRule?.name ?? ''}
  confirmLabel="Run scan"
  submit={submitBackfill}
/>
