<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Progress } from '$lib/components/ui/progress';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import { apiClient } from '$lib/api/browser-client';
  import { updateProjectApiKeyUsagePolicy } from '$lib/api/project-api-keys';
  import {
    customWindowUnitOptions,
    customWindowUnitSeconds,
    formatLimitValue,
    limitDisplayName,
    limitKindLabel,
    limitUsagePercent,
    limitWindowOptions,
    relativeTime,
    splitCustomWindow,
    windowPolicyLabel,
    type ApiKeyLimitPolicyView,
    type CustomWindowUnit,
    type LimitWindowPolicy,
  } from './limit-format';

  let {
    organizationId,
    keyId,
    entry,
    canManage,
    onDelete,
    onReload,
  } = $props<{
    organizationId: string;
    keyId: string;
    entry: ApiKeyLimitPolicyView;
    canManage: boolean;
    onDelete: () => void;
    onReload: () => Promise<void>;
  }>();

  // Local draft owns editable controls; usage figures stay live from the server prop.
  let limitValue = $state(untrack(() => String(entry.policy.limitValue)));
  let windowPolicy = $state<LimitWindowPolicy>(untrack(() => entry.policy.windowPolicy));
  const initialWindow = untrack(() => splitCustomWindow(entry.policy.customWindowSeconds ?? 259200));
  let customWindowValue = $state(String(initialWindow.value));
  let customWindowUnit = $state<CustomWindowUnit>(initialWindow.unit);
  let enabled = $state(untrack(() => entry.policy.enabled));

  const usagePercent = $derived(limitUsagePercent(entry));
  const customWindowSeconds = $derived(
    Math.max(1, Math.round(Number(customWindowValue) || 0)) * customWindowUnitSeconds(customWindowUnit),
  );
  const nextReset = $derived(
    entry.usage.windowEnd ? relativeTime(entry.usage.windowEnd, 'never') : null,
  );
  const committedValue = $derived(entry.usage.usedValue + entry.usage.reservedValue);
  const limitStep = $derived(entry.policy.metric === 'cost_usd' ? '0.000001' : '1');
  const limitMin = $derived(entry.policy.metric === 'cost_usd' ? '0.000001' : '1');

  function restorePersistedDraft(): void {
    limitValue = String(entry.policy.limitValue);
    windowPolicy = entry.policy.windowPolicy;
    const persistedWindow = splitCustomWindow(entry.policy.customWindowSeconds ?? 259200);
    customWindowValue = String(persistedWindow.value);
    customWindowUnit = persistedWindow.unit;
    enabled = entry.policy.enabled;
  }

  async function save(): Promise<void> {
    if (!canManage) return;
    await tick();
    const value = Number(limitValue);
    if (!Number.isFinite(value) || value <= 0) return;
    try {
      await updateProjectApiKeyUsagePolicy(apiClient.withOrganization(organizationId), keyId, entry.policy.id, {
        enabled,
        limitValue: value,
        windowPolicy,
        customWindowSeconds: windowPolicy === 'custom' ? customWindowSeconds : null,
      });
      await onReload();
    } catch {
      // Save-less limit edits stay silent, but restore the persisted value immediately.
      restorePersistedDraft();
      await onReload();
    }
  }
</script>

<div
  class="rounded-lg border border-border bg-card p-3 shadow-none transition-colors {enabled
    ? ''
    : 'opacity-70'}"
>
  <div class="flex items-start justify-between gap-3">
    <div class="flex min-w-0 items-center gap-2.5">
      <Switch
        size="sm"
        checked={enabled}
        disabled={!canManage}
        aria-label={enabled ? 'Disable limit' : 'Enable limit'}
        onCheckedChange={(next) => {
          enabled = next;
          void save();
        }}
      />
      <div class="min-w-0">
        <span class="block truncate text-body font-medium">{limitDisplayName(entry)}</span>
        <span class="mt-0.5 block truncate text-caption text-muted-foreground">
          {limitKindLabel(entry.policy.metric, entry.policy.mode)} · {windowPolicyLabel(windowPolicy)}
        </span>
      </div>
    </div>
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      class="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      disabled={!canManage}
      aria-label="Delete limit"
      onclick={onDelete}
    >
      <Trash2 class="size-3.5" />
    </Button>
  </div>

  <div class="mt-3 flex flex-wrap items-end gap-x-4 gap-y-2">
    <div class="grid gap-1">
      <span class="text-caption text-muted-foreground">Limit</span>
      <Input
        name="limitValue"
        type="number"
        min={limitMin}
        step={limitStep}
        bind:value={limitValue}
        disabled={!canManage}
        onchange={() => void save()}
        class="h-7 w-28 rounded-md text-body shadow-none"
      />
    </div>
    <div class="grid gap-1">
      <span class="text-caption text-muted-foreground">Period</span>
      <Select.Root
        type="single"
        value={windowPolicy}
        onValueChange={(value) => {
          if (!value) return;
          windowPolicy = value as LimitWindowPolicy;
          void save();
        }}
      >
        <Select.Trigger
          class="h-7 w-32 justify-between rounded-md text-body shadow-none"
          disabled={!canManage}
        >
          {windowPolicyLabel(windowPolicy)}
        </Select.Trigger>
        <Select.Content class="rounded-md border-border">
          {#each limitWindowOptions as option (option.value)}
            <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    {#if windowPolicy === 'custom'}
      <div class="grid gap-1">
        <span class="text-caption text-muted-foreground">Every</span>
        <div class="flex items-center gap-1.5">
          <Input
            type="number"
            min="1"
            step="1"
            bind:value={customWindowValue}
            disabled={!canManage}
            onchange={() => void save()}
            class="h-7 w-20 rounded-md text-body shadow-none"
          />
          <Select.Root
            type="single"
            value={customWindowUnit}
            onValueChange={(value) => {
              if (!value) return;
              customWindowUnit = value as CustomWindowUnit;
              void save();
            }}
          >
            <Select.Trigger
              class="h-7 w-28 justify-between rounded-md text-body shadow-none"
              disabled={!canManage}
            >
              {customWindowUnitOptions.find((option) => option.value === customWindowUnit)?.label ??
                customWindowUnit}
            </Select.Trigger>
            <Select.Content class="rounded-md border-border">
              {#each customWindowUnitOptions as option (option.value)}
                <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      </div>
    {/if}
  </div>

  <div class="mt-3 space-y-1.5">
    <div class="flex items-center justify-between text-label">
      <span class="font-medium">
        {formatLimitValue(entry.policy.metric, committedValue)}
        <span class="font-normal text-muted-foreground">
          of {formatLimitValue(entry.policy.metric, entry.policy.limitValue)} used
        </span>
      </span>
      <span class="text-muted-foreground">{usagePercent.toFixed(0)}%</span>
    </div>
    <Progress value={usagePercent} class="h-1 rounded-md" />
    <div class="flex flex-wrap items-center gap-x-1.5 text-caption text-muted-foreground">
      <span>
        <span class="text-foreground">{formatLimitValue(entry.policy.metric, entry.usage.availableValue)}</span>
        left
      </span>
      {#if entry.usage.reservedValue > 0}
        <span aria-hidden="true">·</span>
        <span>
          <span class="text-foreground">{formatLimitValue(entry.policy.metric, entry.usage.reservedValue)}</span>
          reserved
        </span>
      {/if}
      {#if nextReset}
        <span class="ml-auto">Resets {nextReset}</span>
      {/if}
    </div>
  </div>
</div>
