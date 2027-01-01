<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Popover from '$lib/components/ui/popover';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import Info from '@lucide/svelte/icons/info';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import Route from '@lucide/svelte/icons/route';
  import Server from '@lucide/svelte/icons/server';
  import Target from '@lucide/svelte/icons/target';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import type { GatewayProviderCatalog } from '$lib/gateway/provider-catalog';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { GatewayAutoRouterConfig } from '@provon/gateway/routing/types';
import type { GatewayIntegrationConfig, GatewaySettingsRecord } from '@provon/gateway/settings/schema';
  import type { GatewayModelPolicyRule, GatewayModelPolicyTarget } from '@provon/gateway/routing/model-policy';
  import { apiClient } from '$lib/api/browser-client';
  import { updateGatewayAutoRouter, updateGatewayModelPolicies } from '$lib/api/gateway';
  import { iconSrc, providerConfig } from './provider-models-view';
  import {
    buildRoutingTargetOptions,
    gatewayModelIdMatches,
    routingTargetCapabilityLabel,
    type RoutingTargetCapability,
    type RoutingTargetOption,
  } from './routing-control-view';
  import { toast } from 'svelte-sonner';

  let {
    organizationId,
    gatewaySettings,
    providerCatalog,
    providerKeys,
    open: externalOpen = $bindable(false),
  }: {
    organizationId: string;
    gatewaySettings: GatewaySettingsRecord | null;
    providerCatalog: GatewayProviderCatalog;
    providerKeys: { keys: GatewayProviderKeyManagementRecord[]; error?: string };
    /** Bindable popover state so other surfaces (e.g. the system topology) can open it. */
    open?: boolean;
  } = $props();

  // ── Types ──────────────────────────────────────────────────────────────

  type ProviderRow = { value: string; label: string; iconHref?: string };

  type EditableRule = {
    id: string;
    modelPattern: string;
    primaryTarget: string;
    fallbackTarget: string;
    expanded: boolean;
  };

  // ── Derived data ───────────────────────────────────────────────────────

  const providerRows: ProviderRow[] = $derived(providerCatalog.providers);

  const configuredProviderRows = $derived(
    providerRows.filter((provider) =>
      providerKeys.keys.some((key) => key.provider === provider.value),
    ),
  );

  const hasConnectedProviders = $derived(configuredProviderRows.length > 0);

  const providerLabelById = $derived(new Map(providerRows.map((p) => [p.value, p.label])));

  // One organization-wide target tree: chat and decision bindings are both listed,
  // each tagged with the endpoint families it can serve. The resolver applies
  // the same capability filter per request.
  const targetOptions = $derived(
    buildRoutingTargetOptions({ keys: providerKeys.keys, providerLabels: providerLabelById }),
  );

  const targetOptionByValue = $derived(
    new Map(targetOptions.map((option) => [option.value, option])),
  );

  // ── Gateway config helpers ─────────────────────────────────────────────

  function gatewayConfig(record: GatewaySettingsRecord | null): GatewayIntegrationConfig {
    return (record?.config as GatewayIntegrationConfig | undefined) ?? { providers: [] };
  }

  // ── Model Policies state ───────────────────────────────────────────────

  const initialPolicies = $derived(gatewayConfig(gatewaySettings).modelPolicies ?? []);

  let rules = $state<EditableRule[]>(
    untrack(() => initialPolicies.map(editableRuleFromPolicy).filter(Boolean) as EditableRule[]),
  );

  // Resync from server whenever the loaded record changes (e.g. after save).
  let lastLoadedPoliciesSig = $state('');
  $effect(() => {
    const sig = JSON.stringify(initialPolicies);
    if (sig !== lastLoadedPoliciesSig) {
      lastLoadedPoliciesSig = sig;
      rules = initialPolicies.map(editableRuleFromPolicy).filter(Boolean) as EditableRule[];
    }
  });

  const policyCount = $derived(rules.length);

  let policiesSubmitting = $state(false);

  // ── Auto Router state ──────────────────────────────────────────────────

  const initialAutoRouter = $derived(gatewayConfig(gatewaySettings).autoRouter);

  let autoRouterEnabled = $state(untrack(() => initialAutoRouter?.enabled ?? true));
  let autoRouterQualityCostTradeoff = $state(
    untrack(() => initialAutoRouter?.qualityCostTradeoff ?? 5),
  );

  let lastLoadedAutoRouterSig = $state('');
  $effect(() => {
    const sig = JSON.stringify(initialAutoRouter ?? null);
    if (sig !== lastLoadedAutoRouterSig) {
      lastLoadedAutoRouterSig = sig;
      autoRouterEnabled = initialAutoRouter?.enabled ?? true;
      autoRouterQualityCostTradeoff = initialAutoRouter?.qualityCostTradeoff ?? 5;
    }
  });

  const autoRouterJson = $derived(
    JSON.stringify({
      enabled: autoRouterEnabled,
      qualityCostTradeoff: autoRouterQualityCostTradeoff,
    }),
  );
  let savedAutoRouterSignature = $state(
    untrack(() =>
      JSON.stringify({
        enabled: initialAutoRouter?.enabled ?? true,
        qualityCostTradeoff: initialAutoRouter?.qualityCostTradeoff ?? 5,
      }),
    ),
  );
  let autoRouterSubmitting = $state(false);

  const autoRouterMatchedModels = $derived(computeMatchedModels());
  const autoRouterMatchedModelCount = $derived(autoRouterMatchedModels.length);
  const autoRouterMatchedProviderCount = $derived(
    new Set(autoRouterMatchedModels.map((m) => m.provider)).size,
  );
  const autoRouterQualityLabel = $derived(
    autoRouterQualityCostTradeoff <= 3
      ? 'Quality first'
      : autoRouterQualityCostTradeoff >= 7
        ? 'Cost aware'
        : 'Balanced',
  );
  let autoRouterModelsExpanded = $state(false);

  function providerIconSrc(provider: string): string | null {
    const slug = (providerConfig as Record<string, { iconSlug: string } | undefined>)[provider]?.iconSlug;
    return iconSrc(slug ?? 'model-vendor');
  }

  // ── Popover state ──────────────────────────────────────────────────────

  function onOpenChange(next: boolean) {
    externalOpen = next;
    if (next) {
      // Reset local draft to persisted state on open.
      rules = initialPolicies.map(editableRuleFromPolicy).filter(Boolean) as EditableRule[];
      autoRouterEnabled = initialAutoRouter?.enabled ?? true;
      autoRouterQualityCostTradeoff = initialAutoRouter?.qualityCostTradeoff ?? 5;
    }
  }

  // ── Target helpers ─────────────────────────────────────────────────────

  function targetFromValue(value: string): GatewayModelPolicyTarget | null {
    const option = targetOptionByValue.get(value);
    if (!option) return null;
    return {
      provider: option.provider,
      ...(option.targetId ? { targetId: option.targetId } : {}),
    };
  }

  function valueForTarget(target: GatewayModelPolicyTarget | undefined): string {
    if (!target?.provider) return '';
    return target.targetId ? `target:${target.targetId}` : `provider:${target.provider}`;
  }

  function targetLabel(value: string): string {
    return targetOptionByValue.get(value)?.label ?? 'Select target';
  }

  function targetCapability(value: string): RoutingTargetCapability | null {
    return targetOptionByValue.get(value)?.capability ?? null;
  }

  // ── Rule (de)serialization ─────────────────────────────────────────────

  function editableRuleFromPolicy(policy: GatewayModelPolicyRule, index: number): EditableRule | null {
    const primaryTarget = valueForTarget(policy.primary);
    if (!primaryTarget) return null;
    // The UI edits one same-model fallback; extra fallbacks and model
    // substitutions stay supported through CLI/API but are not edited here.
    const fallbackTarget = valueForTarget(policy.fallbacks?.[0]);
    return {
      id: policy.id || `rule_${index + 1}`,
      modelPattern: policy.modelPattern,
      primaryTarget,
      fallbackTarget,
      expanded: false,
    };
  }

  function serializeRule(rule: EditableRule): GatewayModelPolicyRule | null {
    const modelPattern = rule.modelPattern.trim().toLowerCase();
    const primary = targetFromValue(rule.primaryTarget);
    if (!modelPattern || !primary) return null;

    const fallback = rule.fallbackTarget ? targetFromValue(rule.fallbackTarget) : null;

    return {
      id: stableRuleId(rule.id, modelPattern),
      modelPattern,
      primary,
      ...(fallback
        ? {
            fallbacks: [
              { provider: fallback.provider, ...(fallback.targetId ? { targetId: fallback.targetId } : {}) },
            ],
          }
        : {}),
    };
  }

  function stableRuleId(id: string, modelPattern: string): string {
    const normalized = id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    if (normalized) return normalized;
    return modelPattern.replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'model_policy';
  }

  // ── Rule mutations ─────────────────────────────────────────────────────

  function addRule(): void {
    const firstTarget = targetOptions.find((o) => o.ready)?.value ?? targetOptions[0]?.value ?? '';
    rules = [
      ...rules.map((r) => ({ ...r, expanded: false })),
      {
        id: `rule_${Date.now()}`,
        modelPattern: '',
        primaryTarget: firstTarget,
        fallbackTarget: '',
        expanded: true,
      },
    ];
  }

  function removeRule(id: string): void {
    rules = rules.filter((rule) => rule.id !== id);
    void savePolicies();
  }

  async function toggleExpand(id: string): Promise<void> {
    const rule = rules.find((r) => r.id === id);
    if (!rule) return;

    if (rule.expanded) {
      // Done: validate required fields before collapsing + saving
      if (!rule.modelPattern.trim()) {
        toast.error('Model pattern is required');
        return;
      }
      if (!rule.primaryTarget) {
        toast.error('Primary target is required');
        return;
      }
      rules = rules.map((r) => ({ ...r, expanded: false }));
      await savePolicies();
    } else {
      rules = rules.map((r) => ({
        ...r,
        expanded: r.id === id,
      }));
    }
  }

  /**
   * A fallback must serve the rule's own model, so the options are limited to
   * targets binding that Gateway model id. A wildcard rule names no concrete
   * model until request time, so every other target stays selectable.
   */
  function availableFallbackTargets(rule: EditableRule): RoutingTargetOption[] {
    const pattern = rule.modelPattern.trim().toLowerCase();
    const sameModelId = pattern && !pattern.includes('*') ? pattern : '';
    return targetOptions.filter((option) => {
      if (option.value === rule.primaryTarget) return false;
      if (!sameModelId) return true;
      return option.gatewayModelIds.some((id) => gatewayModelIdMatches(id, sameModelId));
    });
  }

  // ── Auto Router helpers ────────────────────────────────────────────────

  function computeMatchedModels(): Array<{
    provider: string;
    model: string;
    displayModel: string;
    decisionOnly: boolean;
  }> {
    const entries: Array<{
      provider: string;
      model: string;
      displayModel: string;
      decisionOnly: boolean;
    }> = [];
    const seen = new Set<string>();
    for (const key of providerKeys.keys) {
      if (!key.enabled || key.credentials.length === 0) continue;
      for (const binding of key.modelBindings) {
        if (!binding.enabled) continue;
        const gatewayModelId = binding.gatewayModelId.trim();
        const upstreamModelId = binding.upstreamModelId.trim();
        if (!gatewayModelId || !upstreamModelId) continue;
        const mapKey = `${key.provider}:${gatewayModelId.toLowerCase()}`;
        if (seen.has(mapKey)) continue;
        seen.add(mapKey);
        // Decision bindings keep the namespaced `provider/model` id while chat
        // bindings usually store the bare model id; avoid a doubled prefix.
        const providerPrefix = `${key.provider}/`;
        const displayModel = gatewayModelId.startsWith(providerPrefix)
          ? gatewayModelId.slice(providerPrefix.length)
          : gatewayModelId;
        entries.push({
          provider: key.provider,
          model: gatewayModelId,
          displayModel,
          decisionOnly:
            binding.endpointTypes.length > 0 &&
            binding.endpointTypes.every((endpoint) => endpoint === 'decisions'),
        });
      }
    }
    return entries;
  }

  // ── Save handlers ──────────────────────────────────────────────────────

  async function savePolicies(): Promise<void> {
    const payload = rules.flatMap((rule) => serializeRule(rule) ?? []);
    policiesSubmitting = true;
    try {
      await updateGatewayModelPolicies(apiClient.withOrganization(organizationId), { modelPolicies: payload });
      toast.success(payload.length > 0 ? 'Routing rules saved' : 'Routing rules cleared');
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save routing rules');
    } finally {
      policiesSubmitting = false;
    }
  }

  async function applyAutoRouter(): Promise<void> {
    autoRouterSubmitting = true;
    try {
      const config: GatewayAutoRouterConfig = {
        enabled: autoRouterEnabled,
        qualityCostTradeoff: autoRouterQualityCostTradeoff,
      };
      await updateGatewayAutoRouter(apiClient.withOrganization(organizationId), { autoRouter: config });
      savedAutoRouterSignature = autoRouterJson;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update Auto Router');
    } finally {
      autoRouterSubmitting = false;
    }
  }

  function handleAutoRouterToggle(value: boolean): void {
    autoRouterEnabled = value;
    void applyAutoRouter();
  }

  let qualitySaveTimer: ReturnType<typeof setTimeout> | null = null;
  function handleQualityChange(value: number): void {
    autoRouterQualityCostTradeoff = value;
    if (qualitySaveTimer) clearTimeout(qualitySaveTimer);
    qualitySaveTimer = setTimeout(() => {
      qualitySaveTimer = null;
      void applyAutoRouter();
    }, 300);
  }

  onDestroy(() => {
    if (qualitySaveTimer) clearTimeout(qualitySaveTimer);
  });

  // ── Style constants ────────────────────────────────────────────────────

  const GLYPH = 'size-3.5 shrink-0';
</script>

{#snippet capabilityTag(capability: RoutingTargetCapability | null)}
  {#if capability}
    <span
      class="shrink-0 rounded px-1 py-px text-micro font-medium leading-tight {capability === 'decision'
        ? 'bg-primary/10 text-primary'
        : 'bg-muted text-muted-foreground'}"
    >
      {routingTargetCapabilityLabel(capability)}
    </span>
  {/if}
{/snippet}

<Tooltip.Provider delayDuration={200}>
<Popover.Root bind:open={externalOpen} {onOpenChange}>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="sm"
        class="h-7 w-auto justify-start gap-1.5 px-2 whitespace-nowrap"
        aria-label="Routing configuration"
        title="Routing"
      >
        <Route class="{GLYPH} text-muted-foreground" />
        <span class="text-label max-sm:hidden">Routing</span>
        <div class="flex items-center gap-0.5 max-sm:hidden">
          {#if policyCount > 0}
            <span class="inline-flex min-w-4 items-center justify-center rounded bg-muted px-0.5 py-0.5 text-micro font-medium tabular-nums text-muted-foreground">
              {policyCount}
            </span>
          {/if}
          {#if autoRouterEnabled}
            <span class="inline-flex items-center justify-center rounded bg-primary/10 px-0.5 py-0.5 text-micro font-medium text-primary">
              Auto
            </span>
          {/if}
          {#if policyCount === 0 && !autoRouterEnabled}
            <span class="text-micro text-muted-foreground">Direct</span>
          {/if}
        </div>
        <div class="ml-auto flex items-center gap-1.5 max-sm:hidden">
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props: tooltipProps })}
                <span
                  {...tooltipProps}
                  onclick={(e) => e.stopPropagation()}
                  class="flex size-3.5 shrink-0 cursor-help items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground"
                  aria-label="How routing works"
                >
                  <Info class="size-3" />
                </span>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="bottom" class="z-(--z-modal) flex flex-col items-stretch gap-1.5 max-w-none w-80 rounded-md px-2.5 py-2">
              <p class="text-caption font-medium text-background/80">How routing works</p>
              <div class="flex items-center gap-1.5">
                <span class="w-28 shrink-0 rounded bg-white/15 px-1 py-0.5 text-center font-mono text-micro text-white">provider/model</span>
                <span class="shrink-0 text-background/50">→</span>
                <Server class="size-3 shrink-0 text-background/70" />
                <span class="shrink-0 text-caption font-medium text-background">Direct</span>
                <span class="text-micro text-background/60">pinned, no setup</span>
              </div>
              <div class="flex items-center gap-1.5">
                <span class="w-28 shrink-0 rounded bg-white/15 px-1 py-0.5 text-center font-mono text-micro text-white">model</span>
                <span class="shrink-0 text-background/50">→</span>
                <GitBranch class="size-3 shrink-0 text-background/70" />
                <span class="shrink-0 text-caption font-medium text-background">Rules</span>
                <span class="text-micro text-background/60">resolve by rules</span>
              </div>
              <div class="flex items-center gap-1.5">
                <span class="w-28 shrink-0 rounded bg-white/15 px-1 py-0.5 text-center font-mono text-micro text-white">auto</span>
                <span class="shrink-0 text-background/50">→</span>
                <Target class="size-3 shrink-0 text-background/70" />
                <span class="shrink-0 text-caption font-medium text-background">Auto</span>
                <span class="text-micro text-background/60">Provon picks</span>
              </div>
              <p class="border-t border-white/10 pt-1.5 text-micro leading-relaxed text-background/60">
                Rules match model names for both Chat and Decision requests; a target only serves the endpoint families its models support.
              </p>
            </Tooltip.Content>
          </Tooltip.Root>
          <ChevronDown class="{GLYPH} text-muted-foreground" />
        </div>
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content align="end" class="max-h-[min(85vh,42rem)] w-[min(92vw,28rem)] gap-0 overflow-y-auto overscroll-contain p-0">
    {#if !hasConnectedProviders}
      <div class="flex flex-col items-center gap-2 px-4 py-6 text-center">
        <p class="text-label text-muted-foreground">Connect a provider key to configure routing.</p>
      </div>
    {:else}
      <!-- Routing rules -->
      <div class="px-4 pb-2 pt-3">
        <div class="mb-2 flex items-center justify-between gap-2">
          <span class="text-subhead font-medium">Routing rules</span>
          {#if !providerKeys.error && targetOptions.length > 0}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="size-6 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
              onclick={addRule}
              aria-label="Add rule"
              title="Add rule"
            >
              <Plus class="size-3.5" />
            </Button>
          {/if}
        </div>

        {#if providerKeys.error}
          <div class="rounded-md border border-destructive/20 bg-destructive/5 px-2 py-1.5 text-caption text-destructive">
            Provider keys could not be loaded: {providerKeys.error}
          </div>
        {:else if targetOptions.length === 0}
          <p class="py-2 text-center text-caption text-muted-foreground">
            No ready provider keys.
          </p>
        {:else if rules.length === 0}
          <p class="py-1 text-center text-caption text-muted-foreground">
            No routing rules
          </p>
        {:else}
          <div class="space-y-1.5">
            {#each rules as rule (rule.id)}
              <div class="overflow-hidden rounded-xl border border-border/60">
                {#if rule.expanded}
                  <div class="space-y-2 p-3">
                    <div class="flex items-center gap-2">
                      <label class="w-16 shrink-0 text-caption font-medium text-muted-foreground" for="rule-model-{rule.id}">Model</label>
                      <Input
                        id="rule-model-{rule.id}"
                        bind:value={rule.modelPattern}
                        class="h-8 flex-1 font-mono text-label"
                        placeholder="gpt-4o or gpt-4o-*"
                      />
                    </div>

                    <div class="flex items-center gap-2">
                      <label class="w-16 shrink-0 text-caption font-medium text-muted-foreground" for="rule-primary-{rule.id}">Primary</label>
                      <Select.Root type="single" bind:value={rule.primaryTarget}>
                        <Select.Trigger id="rule-primary-{rule.id}" class="h-8 min-w-0 flex-1 justify-between rounded-md text-label shadow-none">
                          {targetLabel(rule.primaryTarget)}
                        </Select.Trigger>
                        <Select.Content class="rounded-md border-border">
                          {#each targetOptions as option}
                            <Select.Item value={option.value} class="text-label">
                              <span class="flex min-w-0 items-center gap-2">
                                <span class="truncate">{option.label}</span>
                                {@render capabilityTag(option.capability)}
                              </span>
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                    </div>

                    <div class="flex items-center gap-2">
                      <label class="w-16 shrink-0 text-caption font-medium text-muted-foreground" for="rule-fallback-{rule.id}">Fallback</label>
                      <Select.Root type="single" bind:value={rule.fallbackTarget}>
                        <Select.Trigger id="rule-fallback-{rule.id}" class="h-8 min-w-0 flex-1 justify-between rounded-md text-label shadow-none">
                          {rule.fallbackTarget ? targetLabel(rule.fallbackTarget) : 'None'}
                        </Select.Trigger>
                        <Select.Content class="rounded-md border-border">
                          <Select.Item value="" class="text-label text-muted-foreground">None</Select.Item>
                          {#each availableFallbackTargets(rule) as option}
                            <Select.Item value={option.value} class="text-label">
                              <span class="flex min-w-0 items-center gap-2">
                                <span class="truncate">{option.label}</span>
                                {@render capabilityTag(option.capability)}
                              </span>
                            </Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                      {#if rule.fallbackTarget}
                        <button
                          type="button"
                          class="shrink-0 text-caption text-muted-foreground hover:text-foreground"
                          onclick={() => (rule.fallbackTarget = '')}
                        >
                          Clear
                        </button>
                      {/if}
                    </div>

                    <div class="flex items-center justify-end gap-1 pt-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        onclick={() => removeRule(rule.id)}
                        aria-label="Remove rule"
                      >
                        <Trash2 class="size-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="h-7 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
                        onclick={() => toggleExpand(rule.id)}
                      >
                        Done
                      </Button>
                    </div>
                  </div>
                {:else}
                  <button
                    type="button"
                    class="flex w-full min-w-0 items-start gap-2 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
                    onclick={() => toggleExpand(rule.id)}
                  >
                    <span class="min-w-0 flex-1">
                      <code class="block break-all font-mono text-label">
                        {rule.modelPattern || 'untitled'}
                      </code>
                      <span class="mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-caption text-muted-foreground">
                        <span class="min-w-0 break-words">{targetLabel(rule.primaryTarget)}</span>
                        {@render capabilityTag(targetCapability(rule.primaryTarget))}
                        {#if rule.fallbackTarget}
                          <ArrowRight class="size-3 shrink-0" />
                          <span class="min-w-0 break-words">{targetLabel(rule.fallbackTarget)}</span>
                          {@render capabilityTag(targetCapability(rule.fallbackTarget))}
                        {/if}
                      </span>
                    </span>
                    <Pencil class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Auto Router -->
      <div class="px-4 pb-4 pt-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-subhead font-medium">Auto Router</span>
          <Switch
            checked={autoRouterEnabled}
            onCheckedChange={handleAutoRouterToggle}
            disabled={autoRouterSubmitting}
          />
        </div>

        <div class="mt-2 rounded-xl bg-muted/40 p-3">
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <span class="text-caption text-muted-foreground">Quality</span>
              <span class="text-caption font-medium">{autoRouterQualityLabel}</span>
              <span class="text-caption text-muted-foreground">Cost</span>
            </div>
            <input
              type="range"
              min="0"
              max="10"
              step="1"
              value={autoRouterQualityCostTradeoff}
              oninput={(event) => handleQualityChange(Number(event.currentTarget.value))}
              class="w-full accent-primary"
              disabled={!autoRouterEnabled}
            />
          </div>
          <div class="mt-3">
            <p class="mb-1.5 text-caption font-medium text-muted-foreground">Available models</p>
            <div class="flex flex-wrap items-center gap-1.5">
            {#each autoRouterMatchedModels.slice(0, autoRouterModelsExpanded ? undefined : 6) as m}
              <span
                class="inline-flex max-w-full items-center gap-1 rounded-md bg-card px-1.5 py-0.5"
                title={`${m.provider}/${m.displayModel}`}
              >
                {#if providerIconSrc(m.provider)}
                  <img src={providerIconSrc(m.provider)} alt="" class="size-3.5 shrink-0 object-contain" />
                {/if}
                <span class="min-w-0 break-all font-mono text-caption">{m.provider}/{m.displayModel}</span>
                {#if m.decisionOnly}
                  <span class="shrink-0 rounded bg-primary/10 px-1 py-px text-micro font-medium leading-tight text-primary">Decision</span>
                {/if}
              </span>
            {/each}
            {#if autoRouterMatchedModels.length > 6}
              <button
                type="button"
                class="rounded-md px-1.5 py-0.5 text-micro text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onclick={() => (autoRouterModelsExpanded = !autoRouterModelsExpanded)}
              >
                {autoRouterModelsExpanded ? 'Show less' : `+${autoRouterMatchedModels.length - 6} more`}
              </button>
            {/if}
            </div>
          </div>
        </div>
      </div>
    {/if}
  </Popover.Content>
</Popover.Root>
</Tooltip.Provider>
