<script lang="ts">
  import { apiClient } from '$lib/api/browser-client';
  import {
    enqueueDiagnosticRuleBackfill,
    setDiagnosticRuleEnabled,
    updateDiagnosticRuleConfiguration,
  } from '$lib/api/diagnostics';
  import ToolbarChip from '$lib/components/shell/ToolbarChip.svelte';
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import { Button } from '$lib/components/ui/button';
  import BackfillDialog, {
    type BackfillDialogSubmission,
  } from '$lib/components/ui/backfill-dialog/BackfillDialog.svelte';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import Radar from '@lucide/svelte/icons/radar';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { cn } from '$lib/utils';
  import DiagnosticRuleCard from './DiagnosticRuleCard.svelte';
  import DiagnosticCoverageProfile from './DiagnosticCoverageProfile.svelte';
  import {
    NOISE_LEVELS,
    isRecommendedCoverage,
    recommendedConfiguration,
    type NoiseLevelId,
  } from './diagnostic-coverage';
  import {
    createRuleEditor,
    createRuleEditors,
    draftPreviewRule,
    draftToConfiguration,
    isRuleConfigDraftDirty,
    isRuleEditorDirty,
    validateRuleConfigDraft,
    type RuleEditorState,
  } from './rule-config-draft';

  let {
    initialRules,
    modelOptions,
    onSavedRules,
  }: {
    initialRules: DiagnosticRule[];
    modelOptions: GatewayModelOption[];
    onSavedRules?: (rules: DiagnosticRule[]) => void;
  } = $props();

  let savedRules = $state<DiagnosticRule[]>(untrack(() => initialRules));
  let editors = $state<Record<string, RuleEditorState>>(
    untrack(() => createRuleEditors(initialRules)),
  );
  let backfillRule = $state<DiagnosticRule | null>(null);
  let backfillDialogOpen = $state(false);
  let saving = $state(false);
  let saveError = $state<string | null>(null);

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
      savedRules = nextRules;
      editors = createRuleEditors(nextRules);
      saveError = null;
    });
  });

  const enabledCount = $derived(savedRules.filter((rule) => rule.status === 'enabled').length);
  const allPaused = $derived(savedRules.length > 0 && enabledCount === 0);
  const coverageRules = $derived(
    savedRules.map((rule) => draftPreviewRule(rule, editors[rule.id] ?? createRuleEditor(rule))),
  );
  const dirtyRuleIds = $derived(
    savedRules
      .filter((rule) => {
        const editor = editors[rule.id];
        return editor ? isRuleEditorDirty(rule, editor) : false;
      })
      .map((rule) => rule.id),
  );
  const invalidRuleIds = $derived(
    savedRules
      .filter((rule) => {
        const editor = editors[rule.id];
        return editor ? Object.keys(validateRuleConfigDraft(editor.draft)).length > 0 : false;
      })
      .map((rule) => rule.id),
  );
  const hasChanges = $derived(dirtyRuleIds.length > 0);
  const hasInvalidChanges = $derived(invalidRuleIds.length > 0);
  const recommendedCoverage = $derived(isRecommendedCoverage(coverageRules));
  const showRestoreRecommended = $derived(!recommendedCoverage);
  const statusToneClass = $derived(
    saving
      ? 'text-muted-foreground'
      : hasInvalidChanges
        ? 'text-destructive'
        : hasChanges
          ? 'text-warning'
          : 'text-success',
  );

  function replaceSavedRule(updated: DiagnosticRule): void {
    savedRules = savedRules.map((rule) => (rule.id === updated.id ? updated : rule));
  }

  function handleEnabledChange(ruleId: string, enabled: boolean): void {
    const editor = editors[ruleId];
    if (editor) editor.enabled = enabled;
    saveError = null;
  }

  function handleNoiseChange(level: NoiseLevelId): void {
    const confidence = NOISE_LEVELS.find((entry) => entry.id === level)?.confidence;
    if (typeof confidence !== 'number' || saving) return;
    for (const rule of savedRules) {
      const editor = editors[rule.id];
      if (editor) editor.draft.minDiagnosticConfidence = String(confidence);
    }
    saveError = null;
  }

  function stageRecommendedCoverage(): void {
    if (saving) return;
    for (const rule of savedRules) {
      const recommendedRule: DiagnosticRule = {
        ...rule,
        configuration: recommendedConfiguration(rule),
      };
      editors[rule.id] = createRuleEditor(recommendedRule);
    }
    saveError = null;
  }

  function discardChanges(): void {
    if (saving) return;
    editors = createRuleEditors(savedRules);
    saveError = null;
  }

  async function saveAllChanges(): Promise<void> {
    if (saving || !hasChanges) return;
    if (hasInvalidChanges) {
      saveError = 'Fix the highlighted fields before saving.';
      return;
    }

    saving = true;
    saveError = null;
    const failures: string[] = [];

    try {
      for (const rule of savedRules) {
        const editor = editors[rule.id];
        if (!editor) continue;

        const persistedEnabled = rule.status === 'enabled';
        const statusChanged = editor.enabled !== persistedEnabled;
        const configurationChanged = isRuleConfigDraftDirty(rule, editor.draft);
        if (!statusChanged && !configurationChanged) continue;

        let updatedRule = rule;
        try {
          if (statusChanged) {
            updatedRule = await setDiagnosticRuleEnabled(apiClient, rule.id, editor.enabled);
            replaceSavedRule(updatedRule);
          }
          if (configurationChanged) {
            updatedRule = await updateDiagnosticRuleConfiguration(
              apiClient,
              rule.id,
              draftToConfiguration(updatedRule, editor.draft),
            );
          }
          replaceSavedRule(updatedRule);
          editors[updatedRule.id] = createRuleEditor(updatedRule);
        } catch (error) {
          failures.push(rule.id);
          toast.error(`Failed to save ${rule.name}`, {
            description: error instanceof Error ? error.message : undefined,
          });
        }
      }

      if (failures.length > 0) {
        saveError = `${failures.length} rule change${failures.length === 1 ? '' : 's'} could not be saved.`;
      } else {
        toast.success('All rule changes saved');
        onSavedRules?.(savedRules);
      }
    } finally {
      saving = false;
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
        count={savedRules.length > 0 ? enabledCount : null}
        countTone={allPaused ? 'warning' : 'muted'}
        class="mr-1 shrink-0 {allPaused ? 'text-warning hover:text-warning' : ''}"
        aria-label={`Diagnostic rules: ${enabledCount} of ${savedRules.length} active`}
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
    Diagnostic rules · {enabledCount}/{savedRules.length} active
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
          {enabledCount} of {savedRules.length} failure families active
        </p>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
        <div class="space-y-3">
          <DiagnosticCoverageProfile
            rules={coverageRules}
            busy={saving}
            onNoiseChange={handleNoiseChange}
          />

          {#each savedRules as rule (rule.id)}
            {@const editor = editors[rule.id]}
            {#if editor}
              <DiagnosticRuleCard
                {rule}
                {editor}
                {modelOptions}
                saving={saving}
                onEnabledChange={(enabled) => handleEnabledChange(rule.id, enabled)}
                onBackfill={requestBackfill}
              />
            {/if}
          {/each}
        </div>
      </div>

      <footer class="shrink-0 border-t border-border bg-card px-4 py-3">
        {#if saveError}
          <p class="mb-2 flex items-start gap-1.5 text-micro leading-snug text-destructive" role="alert">
            <CircleAlert class="mt-px size-3.5 shrink-0" />
            <span>{saveError}</span>
          </p>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <p class={cn('text-micro font-medium', statusToneClass)} aria-live="polite">
              {#if saving}
                Saving changes…
              {:else if hasInvalidChanges}
                Fix highlighted fields to save.
              {:else if hasChanges}
                {dirtyRuleIds.length} rule{dirtyRuleIds.length === 1 ? '' : 's'} with unsaved changes
              {:else}
                No unsaved changes
              {/if}
            </p>
            {#if showRestoreRecommended}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-7 shrink-0 px-1.5 text-label"
                disabled={saving}
                onclick={stageRecommendedCoverage}
              >
                Restore recommended
              </Button>
            {/if}
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-8"
              disabled={!hasChanges || saving}
              onclick={discardChanges}
            >
              Discard
            </Button>
            <Button
              type="button"
              size="sm"
              class="h-8 min-w-32"
              disabled={!hasChanges || hasInvalidChanges || saving}
              onclick={() => void saveAllChanges()}
            >
              {#if saving}
                <LoaderCircle class="size-3.5 animate-spin" />
                Saving…
              {:else}
                Save all changes
              {/if}
            </Button>
          </div>
        </div>
      </footer>
    </div>
  </ResizableDetailDrawer>
{/if}

<BackfillDialog
  bind:open={backfillDialogOpen}
  targetName={backfillRule?.name ?? ''}
  confirmLabel="Run scan"
  submit={submitBackfill}
/>
