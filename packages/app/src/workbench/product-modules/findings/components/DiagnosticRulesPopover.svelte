<script lang="ts">
  import { apiClient } from '$lib/api/browser-client';
  import {
    enqueueDiagnosticRuleBackfill,
    setDiagnosticRuleEnabled,
    updateDiagnosticRuleConfiguration,
  } from '$lib/api/diagnostics';
  import { Button } from '$lib/components/ui/button';
  import ModelSelect from '$lib/components/ui/model-select/ModelSelect.svelte';
  import BackfillDialog, {
    type BackfillDialogSubmission,
  } from '$lib/components/ui/backfill-dialog/BackfillDialog.svelte';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import { Textarea } from '$lib/components/ui/textarea';
  import type {
    DiagnosticRule,
    SignalOverride,
  } from '@provon/diagnostics/rules/definitions';
  import { FINDING_SEVERITIES, type FindingSeverity } from '@provon/diagnostics/types';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import History from '@lucide/svelte/icons/history';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Radar from '@lucide/svelte/icons/radar';
  import { iconForDiagnosticRule } from './finding-stage-icons';
  import {
    deriveUseDefaultReviewModel,
    resolveReviewModelUpdate,
  } from './rule-configuration-payload';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';

  let {
    initialRules,
    modelOptions,
  }: {
    initialRules: DiagnosticRule[];
    modelOptions: GatewayModelOption[];
  } = $props();

  let rules = $state<DiagnosticRule[]>(untrack(() => initialRules));
  let mutatingRuleId = $state<string | null>(null);
  let configuringRuleId = $state<string | null>(null);
  let keywords = $state('');
  let minSignalScore = $state('0.25');
  let minDiagnosticConfidence = $state('0.25');
  let reviewModel = $state('');
  let useDefaultModel = $state(false);
  let signalOverrides = $state<Partial<Record<string, SignalOverride>>>({});
  let backfillRule = $state<DiagnosticRule | null>(null);
  let backfillDialogOpen = $state(false);

  type TooltipHoverProps = {
    onpointerenter?: (event: PointerEvent) => void;
    onpointerleave?: (event: PointerEvent) => void;
  };
  let popoverOpen = $state(false);
  let tooltipOpen = $state(false);
  let triggerHovered = $state(false);
  let triggerEl: HTMLElement | null = null;
  let lastPointer: { x: number; y: number } | null = null;

  // Track the pointer at window level so the reopen check survives a layer
  // marking the trigger pointer-events:none while the popover is open.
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

  // Reopen the hover tooltip deterministically when the popover is dismissed
  // while the pointer is parked on the button.
  $effect(() => {
    if (!popoverOpen && pointerIsOverTrigger()) tooltipOpen = true;
  });

  $effect(() => {
    const nextRules = initialRules;
    untrack(() => {
      rules = nextRules;
      configuringRuleId = null;
    });
  });

  const enabledCount = $derived(rules.filter((rule) => rule.status === 'enabled').length);
  const allPaused = $derived(rules.length > 0 && enabledCount === 0);
  const configuringRule = $derived(
    rules.find((rule) => rule.id === configuringRuleId) ?? null,
  );

  function signalLabel(kind: string): string {
    return kind
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  function isSignalEnabled(kind: string): boolean {
    return signalOverrides[kind]?.enabled !== false;
  }

  function getSignalSeverity(kind: string): FindingSeverity | undefined {
    return signalOverrides[kind]?.severity;
  }

  function toggleSignal(kind: string, enabled: boolean): void {
    const current = signalOverrides[kind] ?? {};
    if (enabled) {
      const { enabled: _e, ...rest } = current;
      signalOverrides = {
        ...signalOverrides,
        [kind]: Object.keys(rest).length > 0 ? rest : undefined,
      };
    } else {
      signalOverrides = {
        ...signalOverrides,
        [kind]: { ...current, enabled: false },
      };
    }
  }

  function setSignalSeverity(kind: string, severity: FindingSeverity | 'default'): void {
    const current = signalOverrides[kind] ?? {};
    if (severity === 'default') {
      const { severity: _s, ...rest } = current;
      signalOverrides = {
        ...signalOverrides,
        [kind]: Object.keys(rest).length > 0 ? rest : undefined,
      };
    } else {
      signalOverrides = {
        ...signalOverrides,
        [kind]: { ...current, severity },
      };
    }
  }

  async function toggleRule(rule: DiagnosticRule, enabled: boolean): Promise<void> {
    if (mutatingRuleId) return;
    mutatingRuleId = rule.id;
    try {
      replaceRule(await setDiagnosticRuleEnabled(apiClient, rule.id, enabled));
      toast.success(enabled ? 'Rule enabled' : 'Rule disabled');
    } catch (error) {
      toast.error('Failed to update rule', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      mutatingRuleId = null;
    }
  }

  function toggleConfiguration(rule: DiagnosticRule): void {
    if (configuringRuleId === rule.id) {
      configuringRuleId = null;
      return;
    }
    configuringRuleId = rule.id;
    keywords = rule.configuration.keywords.join('\n');
    minSignalScore = String(rule.configuration.minSignalScore);
    minDiagnosticConfidence = String(rule.configuration.minDiagnosticConfidence);
    reviewModel = rule.configuration.reviewModel ?? '';
    useDefaultModel = deriveUseDefaultReviewModel(rule.configuration);
    signalOverrides = { ...(rule.configuration.signalOverrides ?? {}) };
  }

  async function saveConfiguration(): Promise<void> {
    const rule = configuringRule;
    if (!rule || mutatingRuleId) return;
    const signalScore = Number(minSignalScore);
    if (!Number.isFinite(signalScore) || signalScore < 0 || signalScore > 1) {
      toast.error('Minimum signal score must be between 0 and 1.');
      return;
    }
    const diagnosticConfidence = Number(minDiagnosticConfidence);
    if (
      !Number.isFinite(diagnosticConfidence) ||
      diagnosticConfidence < 0 ||
      diagnosticConfidence > 1
    ) {
      toast.error('Minimum diagnostic confidence must be between 0 and 1.');
      return;
    }
    mutatingRuleId = rule.id;
    try {
      replaceRule(
        await updateDiagnosticRuleConfiguration(apiClient, rule.id, {
          keywords: keywords
            .split('\n')
            .map((keyword) => keyword.trim())
            .filter(Boolean),
          minSignalScore: signalScore,
          minDiagnosticConfidence: diagnosticConfidence,
          // The discovery policy is not edited in this popover; preserve the
          // rule's existing value (production default: candidates_only).
          reviewerDiscoveryPolicy: rule.configuration.reviewerDiscoveryPolicy,
          reviewModel: resolveReviewModelUpdate({
            useDefaultModel,
            reviewModel,
          }),
          signalOverrides,
          // Lexicon overrides are an API-level vocabulary customization; the
          // popover does not edit them, so keep whatever the rule already has.
          lexicon: rule.configuration.lexicon,
        }),
      );
      configuringRuleId = null;
      toast.success('Rule configuration saved');
    } catch (error) {
      toast.error('Failed to save rule configuration', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      mutatingRuleId = null;
    }
  }

  function requestBackfill(rule: DiagnosticRule): void {
    if (mutatingRuleId || rule.status !== 'enabled') return;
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

  function confidencePercent(value: number): string {
    return `${Math.round(value * 100)}%`;
  }
</script>

<Popover.Root bind:open={popoverOpen}>
  <Tooltip.Root
    open={tooltipOpen && !popoverOpen}
    onOpenChange={(next) => (tooltipOpen = next)}
    disableCloseOnTriggerClick
  >
    <Tooltip.Trigger>
      {#snippet child({ props: tooltipProps })}
        {@const tooltipHover = tooltipProps as TooltipHoverProps}
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button
              {...tooltipProps}
              {...props}
              variant="ghost"
              size="icon-lg"
              class="relative mr-1 shrink-0 {allPaused
                ? 'text-warning hover:text-warning'
                : 'text-muted-foreground hover:text-foreground'}"
              aria-label="Diagnostic rules: {enabledCount} of {rules.length} active"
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
              <Radar class="size-3.5" />
              {#if rules.length > 0}
                <span
                  class="absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-micro font-medium leading-none tabular-nums {allPaused
                    ? 'bg-warning text-warning-foreground'
                    : 'bg-primary text-primary-foreground'}"
                  aria-hidden="true"
                >
                  {enabledCount}
                </span>
              {/if}
            </Button>
          {/snippet}
        </Popover.Trigger>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
      Diagnostic rules · {enabledCount}/{rules.length} active
    </Tooltip.Content>
  </Tooltip.Root>

  <Popover.Content
    align="end"
    sideOffset={8}
    class="w-[420px] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-lg border-border p-0"
  >
    <div class="px-3 pt-2.5 pb-1">
      <div class="text-label font-semibold text-foreground">Diagnostic rules</div>
    </div>

    <div class="max-h-[min(65vh,560px)] overflow-y-auto px-1.5 pb-1.5">
      {#each rules as rule (rule.id)}
        {@const enabled = rule.status === 'enabled'}
        {@const busy = mutatingRuleId === rule.id}
        {@const expanded = configuringRuleId === rule.id}
        {@const RuleIcon = iconForDiagnosticRule(rule.key)}
        <div
          class="group rounded-md border border-transparent {expanded ? 'border-border bg-muted/15' : ''}"
        >
          <div class="flex items-center gap-1.5 px-2.5 py-2">
            <button
              type="button"
              class="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left {expanded ? '' : 'hover:bg-muted/50'}"
              onclick={() => toggleConfiguration(rule)}
              aria-expanded={expanded}
              aria-label="{expanded ? 'Collapse' : 'Expand'} {rule.name} configuration"
            >
              <RuleIcon class="size-4 shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-label font-medium text-foreground" title={rule.description}>
                  {rule.name}
                </div>
                {#if !expanded}
                  <div class="mt-0.5 truncate text-micro text-muted-foreground">
                    {rule.configuration.keywords.length === 0
                      ? 'All conversations'
                      : `${rule.configuration.keywords.length} keyword${rule.configuration.keywords.length === 1 ? '' : 's'}`}
                    · ≥ {confidencePercent(rule.configuration.minDiagnosticConfidence)} confidence
                  </div>
                {/if}
              </div>
            </button>
            <Switch
              checked={enabled}
              disabled={Boolean(mutatingRuleId)}
              onCheckedChange={(checked) => toggleRule(rule, Boolean(checked))}
              aria-label="{enabled ? 'Disable' : 'Enable'} {rule.name}"
            />
            <button
              type="button"
              class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onclick={() => toggleConfiguration(rule)}
              title={expanded ? 'Collapse' : 'Expand'}
              aria-label={expanded ? 'Collapse rule configuration' : 'Expand rule configuration'}
              aria-expanded={expanded}
            >
              {#if expanded}
                <ChevronUp class="size-3.5" />
              {:else}
                <ChevronDown class="size-3.5" />
              {/if}
            </button>
          </div>

          {#if expanded}
            <form
              class="grid gap-3.5 px-2.5 pb-3"
              onsubmit={(event) => {
                event.preventDefault();
                void saveConfiguration();
              }}
            >
              <div class="space-y-1.5">
                <div class="flex items-baseline justify-between gap-2">
                  <span class="text-caption font-medium text-foreground">Keywords</span>
                  <span class="text-micro text-muted-foreground">One per line · empty matches all</span>
                </div>
                <Textarea
                  id="rule-keywords-{rule.id}"
                  bind:value={keywords}
                  rows={3}
                  class="min-h-16 text-label"
                  placeholder={'timeout\npayment failed'}
                />
              </div>

              <div class="grid gap-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-caption font-medium text-foreground">Publication confidence</span>
                  <Input
                    id="rule-confidence-{rule.id}"
                    bind:value={minDiagnosticConfidence}
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    class="h-8 w-20 text-label tabular-nums"
                  />
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="text-caption font-medium text-foreground">Minimum signal score</span>
                  <Input
                    id="rule-score-{rule.id}"
                    bind:value={minSignalScore}
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    class="h-8 w-20 text-label tabular-nums"
                  />
                </div>
              </div>

              <div class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-caption font-medium text-foreground">Model review</span>
                  <span class="flex items-center gap-2 text-micro text-muted-foreground">
                    Use deployment default
                    <Switch
                      checked={useDefaultModel}
                      onCheckedChange={(checked) => {
                        useDefaultModel = Boolean(checked);
                      }}
                      aria-label="Use deployment default review model"
                    />
                  </span>
                </div>
                {#if !useDefaultModel}
                  <ModelSelect
                    id="rule-model-{rule.id}"
                    bind:value={reviewModel}
                    options={modelOptions}
                  />
                  {#if !modelOptions.some((option) => option.status === 'ready')}
                    <span class="block text-micro text-warning">
                      Model review is unavailable. Deterministic findings still run.
                    </span>
                  {/if}
                {/if}
              </div>

              <div class="space-y-1.5">
                <span class="text-caption font-medium text-foreground">Signal overrides</span>
                <div class="space-y-1">
                  {#each rule.categoryKeys as kind (kind)}
                    <div class="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/30">
                      <Switch
                        checked={isSignalEnabled(kind)}
                        onCheckedChange={(checked) => toggleSignal(kind, Boolean(checked))}
                        aria-label="Toggle {signalLabel(kind)}"
                        class="size-4 [&_span]:size-3"
                      />
                      <div class="min-w-0 flex-1">
                        <div class="truncate text-caption text-foreground">
                          {signalLabel(kind)}
                        </div>
                      </div>
                      <Select.Root
                        type="single"
                        value={getSignalSeverity(kind) ?? 'default'}
                        onValueChange={(value: string) =>
                          setSignalSeverity(kind, value as FindingSeverity | 'default')
                        }
                        disabled={!isSignalEnabled(kind)}
                      >
                        <Select.Trigger
                          class="h-6 w-24 justify-between text-micro"
                          disabled={!isSignalEnabled(kind)}
                        >
                          {(getSignalSeverity(kind) ?? 'default').charAt(0).toUpperCase() + (getSignalSeverity(kind) ?? 'default').slice(1)}
                        </Select.Trigger>
                        <Select.Content class="rounded-md border-border">
                          <Select.Item value="default" class="text-caption">Default</Select.Item>
                          {#each FINDING_SEVERITIES as severity}
                            <Select.Item value={severity} class="text-caption">
                              {severity.charAt(0).toUpperCase() + severity.slice(1)}
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                    </div>
                  {/each}
                </div>
              </div>

              <div class="flex items-center justify-between gap-2 pt-0.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  class="h-7 gap-1.5 text-caption shadow-none"
                  disabled={Boolean(mutatingRuleId) || !enabled}
                  title={enabled ? undefined : 'Enable the rule to scan past conversations.'}
                  onclick={(event) => {
                    event.stopPropagation();
                    requestBackfill(rule);
                  }}
                >
                  <History class="size-3.5" />
                  Historical scan…
                </Button>
                <div class="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="h-7 text-label"
                    disabled={busy}
                    onclick={() => (configuringRuleId = null)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" class="h-7 text-label" disabled={busy}>
                    {#if busy}<LoaderCircle class="size-3.5 animate-spin" />{/if}
                    Save
                  </Button>
                </div>
              </div>
            </form>
          {/if}
        </div>
      {/each}
    </div>
  </Popover.Content>

  <BackfillDialog
    bind:open={backfillDialogOpen}
    targetName={backfillRule?.name ?? ''}
    confirmLabel="Run scan"
    submit={submitBackfill}
  />
</Popover.Root>
