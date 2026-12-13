<script lang="ts">
  import { Search, Loader2, RefreshCw, Plus, Check, Sparkles, PenLine, ArrowRight, TriangleAlert } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import type { ModelPrice } from '@provon/model-pricing/types';
  import type { ModelInventoryRow } from './models-inventory-view';
  import { apiClient } from '$lib/api/browser-client';
  import {
    discoverGatewayProviderModels,
    enableDiscoveredGatewayModels,
  } from '$lib/api/gateway';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
  import AddModelForm from './AddModelForm.svelte';
  import { buildPriceIndex, normalizeModelKey } from './models-inventory-view';
  import { formatPrice, getPriceValue } from './provider-models-view';
  import {
    buildDiscoveryRows,
    chunkModelIds,
    discoverySelectionSummary,
    ENABLE_MODELS_BATCH_SIZE,
    formatDiscoveryErrorMessage,
    selectedNewModelIds,
    setDiscoveryRowsSelected,
    type DiscoveryRow,
  } from './discover-models-view';

  type Tab = 'discover' | 'custom';

  let {
    projectId,
    projectSlug,
    keys,
    providers,
    models,
    rows,
    providerValue = null,
    family = 'chat',
    initialKeyId = null,
    onClose,
    onSaved,
  }: {
    projectId: string;
    projectSlug: string;
    keys: readonly GatewayProviderKeyManagementRecord[];
    providers: readonly GatewayProviderOption[];
    models: readonly ModelPrice[];
    rows: readonly ModelInventoryRow[];
    providerValue?: string | null;
    family?: 'chat' | 'decision';
    initialKeyId?: string | null;
    onClose: () => void;
    onSaved?: () => Promise<void> | void;
  } = $props();

  let tab = $state<Tab>('discover');

  const scopedKeys = $derived(
    providerValue
      ? keys.filter((key) => targetBelongsToProviderGroup(providerValue, key))
      : keys,
  );
  const usableKeys = $derived(
    scopedKeys.filter((key) => key.enabled && key.credentials.some((credential) => credential.hasSecret)),
  );
  const providerByValue = $derived(new Map(providers.map((provider) => [provider.value, provider])));
  const lockedProvider = $derived(
    providerValue ? (providerByValue.get(providerValue) ?? null) : null,
  );

  let keyId = $state('');
  $effect(() => {
    if (keyId) return;
    if (initialKeyId && usableKeys.some((key) => key.id === initialKeyId)) {
      keyId = initialKeyId;
    } else if (usableKeys[0]) {
      keyId = usableKeys[0].id;
    }
  });

  let phase = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  let errorMessage = $state<string | null>(null);
  let discoverRows = $state<DiscoveryRow[]>([]);
  let query = $state('');
  let checked = $state<Set<string>>(new Set());
  let manualInput = $state('');
  let manualIds = $state<string[]>([]);
  let submitting = $state(false);
  let progress = $state<{ settled: number; total: number; batchIndex: number; batchCount: number } | null>(null);
  let failedIds = $state<string[]>([]);
  let partialMessage = $state<string | null>(null);

  const selectedKey = $derived(usableKeys.find((key) => key.id === keyId) ?? null);
  const selectedProvider = $derived(
    selectedKey ? (providerByValue.get(selectedKey.provider) ?? null) : lockedProvider,
  );
  const filteredRows = $derived(
    query.trim()
      ? discoverRows.filter((row) =>
          `${row.id} ${row.label}`.toLowerCase().includes(query.trim().toLowerCase()),
        )
      : discoverRows,
  );
  const pendingCount = $derived(selectedNewModelIds(discoverRows, checked, manualIds).length);
  const errorText = $derived(formatDiscoveryErrorMessage(errorMessage));
  // Master checkbox reflects the currently filtered/visible rows; the global
  // summary powers the "select all N" action and footer-style counters.
  const visibleSelection = $derived(discoverySelectionSummary(filteredRows, checked));
  const allSelection = $derived(discoverySelectionSummary(discoverRows, checked));
  const hasFilter = $derived(query.trim().length > 0);
  const priceIndex = $derived(buildPriceIndex(models));

  /** Auxiliary reference price (input/output per 1M tokens) when the catalog knows the id. */
  function discoveryPriceText(id: string): string | null {
    const price = priceIndex.get(normalizeModelKey(id));
    if (!price) return null;
    const input = getPriceValue(price, 'input');
    const output = getPriceValue(price, 'output');
    if (input === null && output === null) return null;
    return `${formatPrice(input)} / ${formatPrice(output)}`;
  }

  function resetDiscovery(): void {
    phase = 'idle';
    errorMessage = null;
    discoverRows = [];
    checked = new Set();
    query = '';
    manualInput = '';
    manualIds = [];
  }

  function changeKey(next: string): void {
    keyId = next;
    resetDiscovery();
  }

  async function discover(): Promise<void> {
    if (!keyId) return;
    phase = 'loading';
    errorMessage = null;
    try {
      const client = apiClient.withProject(projectId);
      const result = await discoverGatewayProviderModels(client, keyId);
      if (!result.ok) {
        phase = 'error';
        errorMessage = result.error ?? 'Could not list models from this provider.';
        discoverRows = [];
        return;
      }
      const key = usableKeys.find((candidate) => candidate.id === keyId);
      discoverRows = key ? buildDiscoveryRows(result.models, key, selectedProvider) : [];
      // Opt-in selection: start empty so a large provider catalog is not bulk-added.
      checked = new Set();
      phase = 'ready';
    } catch (error) {
      phase = 'error';
      errorMessage = error instanceof Error ? error.message : 'Model discovery failed.';
    }
  }

  function toggleRow(id: string, value: boolean): void {
    const next = new Set(checked);
    if (value) next.add(id);
    else next.delete(id);
    checked = next;
  }

  /** Tri-state master: select/deselect every selectable row in the current filter. */
  function toggleVisible(value: boolean): void {
    checked = setDiscoveryRowsSelected(filteredRows, checked, value);
  }

  function selectAllDiscovered(): void {
    checked = setDiscoveryRowsSelected(discoverRows, checked, true);
  }

  function clearSelection(): void {
    checked = new Set();
  }

  function addManual(): void {
    const id = manualInput.trim();
    if (!id) return;
    if (!manualIds.some((existing) => existing.toLowerCase() === id.toLowerCase())) {
      manualIds = [...manualIds, id];
    }
    manualInput = '';
  }

  function removeManual(id: string): void {
    manualIds = manualIds.filter((item) => item !== id);
  }

  const progressPercent = $derived(
    progress && progress.total > 0 ? Math.round((progress.settled / progress.total) * 100) : 0,
  );

  async function confirmDiscovery(): Promise<void> {
    const models = selectedNewModelIds(discoverRows, checked, manualIds);
    if (models.length === 0) {
      toast.info('Select or add at least one model.');
      return;
    }
    await submitModels(models);
  }

  async function retryFailed(): Promise<void> {
    if (failedIds.length === 0) return;
    await submitModels(failedIds);
  }

  /**
   * Enable ids in server-approved batches of 200, serially. A failed batch is
   * recorded and the remaining batches continue so partial progress is kept;
   * the caller can retry just the failed ids (upserts are idempotent).
   */
  async function submitModels(models: string[]): Promise<void> {
    if (submitting || models.length === 0) return;
    submitting = true;
    partialMessage = null;
    failedIds = [];
    const client = apiClient.withProject(projectId);
    const batches = chunkModelIds(models, ENABLE_MODELS_BATCH_SIZE);
    progress = { settled: 0, total: models.length, batchIndex: 0, batchCount: batches.length };
    const failed: string[] = [];
    let firstError: string | null = null;
    let settled = 0;
    try {
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index]!;
        progress = { ...progress, batchIndex: index + 1 };
        try {
          await enableDiscoveredGatewayModels(client, keyId, { models: batch, family });
        } catch (error) {
          failed.push(...batch);
          if (!firstError) {
            firstError = error instanceof Error ? error.message : 'Could not enable selected models.';
          }
        }
        settled += batch.length;
        progress = { ...progress, settled };
      }

      const succeededCount = models.length - failed.length;
      if (failed.length === 0) {
        toast.success(`${models.length} model${models.length === 1 ? '' : 's'} added to Available models.`);
        await onSaved?.();
        onClose();
        return;
      }

      // Refresh parent inventory so the succeeded bindings are reflected.
      await onSaved?.();
      failedIds = failed;
      const detail = firstError ? ` ${firstError}` : '';
      partialMessage = `${succeededCount} of ${models.length} added; ${failed.length} failed.${detail}`;
      toast.error(`${failed.length} model${failed.length === 1 ? '' : 's'} could not be added.`);
    } finally {
      submitting = false;
      progress = null;
    }
  }

  async function handleCustomSaved(): Promise<void> {
    await onSaved?.();
    onClose();
  }
</script>

<Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
  <Dialog.Content
    showCloseButton={false}
    overlayClass="z-[60] bg-foreground/30 supports-backdrop-filter:backdrop-blur-sm"
    class="z-(--z-popover) flex h-[min(700px,calc(100dvh-32px))] w-[min(720px,calc(100vw-32px))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
  >
    <Dialog.Header class="flex shrink-0 flex-row items-start justify-between gap-4 px-6 pb-3 pt-6">
      <div class="min-w-0">
        <Dialog.Title class="text-title-lg font-medium tracking-tight-title">Add models</Dialog.Title>
        <Dialog.Description class="mt-1 text-body text-muted-foreground">
          Discover models the provider exposes, or add a custom id with optional pricing.
        </Dialog.Description>
      </div>
      <Button variant="ghost" size="icon-sm" class="shrink-0 rounded-full" aria-label="Close" disabled={submitting} onclick={onClose}>
        <span aria-hidden="true">✕</span>
      </Button>
    </Dialog.Header>

    <div class="flex shrink-0 items-center gap-1 px-6 pb-3">
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-label font-medium transition-colors {tab === 'discover' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}"
        onclick={() => (tab = 'discover')}
      >
        <Sparkles class="size-3.5" /> Discover
      </button>
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-label font-medium transition-colors {tab === 'custom' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}"
        onclick={() => (tab = 'custom')}
      >
        <PenLine class="size-3.5" /> Custom &amp; pricing
      </button>
    </div>

    {#if tab === 'discover'}
      {#if usableKeys.length === 0}
        <div class="flex min-h-0 flex-1 flex-col px-6 pb-6">
          <div class="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border/70 px-6 py-10 text-center">
            <span class="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <TriangleAlert class="size-5" aria-hidden="true" />
            </span>
            <p class="text-body font-medium">No ready key for this provider</p>
            <p class="max-w-sm text-caption leading-relaxed text-muted-foreground">
              Connect and enable a provider key with a stored secret first, then discover its models here.
            </p>
          </div>
        </div>
      {:else}
        <div class="flex min-h-0 flex-1 flex-col gap-3 px-6 pb-3">
          <div class="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
            <Select.Root
              type="single"
              value={keyId || undefined}
              onValueChange={(value) => { if (value) changeKey(value); }}
            >
              <Select.Trigger class="h-9 w-full min-w-0 flex-1 justify-between text-label" aria-label="Provider key">
                {selectedKey ? `${selectedProvider?.label ?? selectedKey.provider} · ${selectedKey.displayName}` : 'Select a key'}
              </Select.Trigger>
              <Select.Content>
                {#each usableKeys as key (key.id)}
                  <Select.Item value={key.id}>
                    {providerByValue.get(key.provider)?.label ?? key.provider} · {key.displayName}
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
            <Button variant="outline" size="sm" class="h-9 shrink-0 gap-1.5" onclick={() => void discover()} disabled={phase === 'loading'}>
              {#if phase === 'loading'}
                <Loader2 class="size-4 animate-spin" />
              {:else}
                <RefreshCw class="size-4" />
              {/if}
              {phase === 'ready' ? 'Refresh list' : 'Discover'}
            </Button>
          </div>

          <div class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            {#if phase === 'error'}
              <div class="flex flex-1 flex-col justify-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-5">
                <div class="flex items-start gap-3">
                  <TriangleAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                  <div class="min-w-0 flex-1">
                    <p class="text-label font-medium text-destructive">Discovery failed</p>
                    <p
                      class="mt-1 whitespace-pre-wrap break-words text-caption leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {errorText}
                    </p>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" class="h-8 gap-1.5" onclick={() => void discover()}>
                    <RefreshCw class="size-3.5" /> Retry
                  </Button>
                  <Button variant="ghost" size="sm" class="h-8 gap-1.5" onclick={() => (tab = 'custom')}>
                    Add with pricing <ArrowRight class="size-3.5" />
                  </Button>
                </div>
              </div>
            {:else if phase === 'loading'}
              <div class="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-border/60 py-10 text-muted-foreground">
                <Loader2 class="size-5 animate-spin" />
                <span class="text-label">Listing models from the provider…</span>
              </div>
            {:else if phase === 'ready'}
              <div class="flex min-h-0 flex-1 flex-col gap-2">
                <div class="flex shrink-0 items-center gap-2">
                  <div class="relative min-w-0 flex-1">
                    <div class="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-muted-foreground">
                      <Search class="size-3.5" />
                    </div>
                    <Input bind:value={query} placeholder="Filter models" class="h-9 pl-8 text-label" aria-label="Filter discovered models" />
                  </div>
                  <Checkbox
                    class="shrink-0"
                    checked={visibleSelection.allSelected}
                    indeterminate={visibleSelection.someSelected}
                    onCheckedChange={(value) => toggleVisible(value === true)}
                    aria-label="Select all visible models"
                  />
                  <button
                    type="button"
                    class="hidden shrink-0 rounded text-label font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-[480px]:inline"
                    onclick={() => toggleVisible(!visibleSelection.allSelected)}
                  >
                    {hasFilter ? 'Select matching' : 'Select all'}
                  </button>
                  <span class="hidden shrink-0 tabular-nums text-micro text-muted-foreground min-[560px]:inline">
                    {visibleSelection.selectedCount}/{visibleSelection.selectableCount}
                  </span>
                  {#if hasFilter && allSelection.selectableCount > visibleSelection.selectableCount}
                    <button
                      type="button"
                      class="shrink-0 rounded-full px-2 py-1 text-micro font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onclick={selectAllDiscovered}
                    >
                      All {allSelection.selectableCount}
                    </button>
                  {/if}
                  {#if allSelection.selectedCount > 0}
                    <button
                      type="button"
                      class="shrink-0 rounded-full px-2 py-1 text-micro font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onclick={clearSelection}
                    >
                      Clear
                    </button>
                  {/if}
                </div>
                <ul class="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain rounded-xl border border-border/60">
                  {#each filteredRows as row (row.id)}
                    <li class="flex items-center gap-3 px-3 py-2.5">
                      <Checkbox
                        checked={row.added || checked.has(row.id)}
                        disabled={row.added}
                        onCheckedChange={(value) => toggleRow(row.id, value === true)}
                        aria-label={`Select ${row.label}`}
                      />
                      <div class="min-w-0 flex-1">
                        <p class="truncate text-label font-medium">{row.label}</p>
                        {#if row.label !== row.id}
                          <p class="truncate font-mono text-micro text-muted-foreground">{row.id}</p>
                        {/if}
                      </div>
                      {#if discoveryPriceText(row.id)}
                        <span
                          class="hidden shrink-0 text-caption tabular-nums text-muted-foreground min-[560px]:inline"
                          title="Input / output price per 1M tokens. Reference price for entry and trace cost estimation."
                        >
                          {discoveryPriceText(row.id)}
                        </span>
                      {/if}
                      {#if row.added}
                        <span class="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground">
                          <Check class="size-3" /> Added
                        </span>
                      {/if}
                    </li>
                  {:else}
                    <li class="px-3 py-8 text-center text-caption text-muted-foreground">No models match your filter.</li>
                  {/each}
                </ul>
              </div>
            {:else}
              <div class="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-border/70 px-6 py-10 text-center">
                <span class="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Sparkles class="size-5" aria-hidden="true" />
                </span>
                <p class="text-body font-medium">
                  Discover{selectedProvider ? ` ${selectedProvider.label}` : ''} models
                </p>
                <p class="max-w-sm text-caption leading-relaxed text-muted-foreground">
                  Fetch the model list from this key's endpoint, then pick what to route. You can also paste an exact id below.
                </p>
                <Button size="sm" class="mt-1 h-8 gap-1.5" onclick={() => void discover()}>
                  <RefreshCw class="size-3.5" /> Discover models
                </Button>
              </div>
            {/if}
          </div>

          <div class="shrink-0 rounded-xl border border-border/60 p-3">
            <div class="flex items-center justify-between gap-2">
              <p class="text-caption font-medium text-muted-foreground">
                Exact model id <span class="font-normal">· no price needed</span>
              </p>
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1 text-caption font-medium text-muted-foreground transition-colors hover:text-foreground"
                onclick={() => (tab = 'custom')}
              >
                Add with pricing <ArrowRight class="size-3" />
              </button>
            </div>
            <div class="mt-2 flex gap-2">
              <Input
                bind:value={manualInput}
                placeholder="e.g. vendor/new-model-2026"
                class="h-9 min-w-0 flex-1 text-label"
                onkeydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addManual(); } }}
              />
              <Button variant="outline" size="sm" class="h-9 shrink-0 gap-1" onclick={addManual}>
                <Plus class="size-4" /> Add
              </Button>
            </div>
            {#if manualIds.length > 0}
              <div class="mt-2 flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
                {#each manualIds as id (id)}
                  <span class="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-caption">
                    {id}
                    <button type="button" class="text-muted-foreground hover:text-foreground" aria-label={`Remove ${id}`} onclick={() => removeManual(id)}>✕</button>
                  </span>
                {/each}
              </div>
            {/if}
          </div>
        </div>

        {#if partialMessage}
          <div class="shrink-0 px-6 pt-3">
            <div class="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 p-3">
              <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <p class="text-label font-medium text-warning">Some models could not be added</p>
                <p class="mt-0.5 break-words text-caption leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                  {partialMessage}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                class="h-8 shrink-0 gap-1.5"
                disabled={submitting}
                onclick={() => void retryFailed()}
              >
                <RefreshCw class="size-3.5" /> Retry {failedIds.length}
              </Button>
            </div>
          </div>
        {/if}

        <div class="shrink-0 border-t border-border/60">
          {#if progress}
            <div class="px-6 pt-3">
              <div class="flex items-center justify-between gap-2 text-caption text-muted-foreground">
                <span class="truncate">
                  Adding in batches… {progress.batchIndex}/{progress.batchCount}
                </span>
                <span class="shrink-0 tabular-nums">{progress.settled}/{progress.total}</span>
              </div>
              <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  class="h-full rounded-full bg-primary transition-[width] duration-200"
                  style="width: {progressPercent}%"
                ></div>
              </div>
            </div>
          {/if}
          <div class="flex items-center justify-between gap-3 px-6 py-4">
            <p class="min-w-0 text-caption text-muted-foreground">
              {#if progress}
                {progress.settled} of {progress.total} models processed
              {:else if pendingCount > 0}
                {pendingCount} new model{pendingCount === 1 ? '' : 's'} selected
                {#if pendingCount > ENABLE_MODELS_BATCH_SIZE}
                  <span class="text-muted-foreground/80">· {Math.ceil(pendingCount / ENABLE_MODELS_BATCH_SIZE)} batches</span>
                {/if}
              {:else}
                No new models selected
              {/if}
            </p>
            <div class="flex shrink-0 items-center gap-2">
              <Button variant="ghost" size="sm" disabled={submitting} onclick={onClose}>Cancel</Button>
              <Button size="sm" class="gap-1.5" onclick={() => void confirmDiscovery()} disabled={submitting || usableKeys.length === 0 || pendingCount === 0}>
                {#if submitting}<Loader2 class="size-4 animate-spin" />{/if}
                {#if submitting}Adding…{:else}Add to Available models{/if}
              </Button>
            </div>
          </div>
        </div>
      {/if}
    {:else}
      <AddModelForm
        {projectId}
        {projectSlug}
        {providers}
        {models}
        {keys}
        {rows}
        initialProvider={providerValue ?? null}
        lockProvider={Boolean(providerValue)}
        onClose={onClose}
        onSaved={handleCustomSaved}
      />
    {/if}
  </Dialog.Content>
</Dialog.Root>
