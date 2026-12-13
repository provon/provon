<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import type {
    FindingFilterCounts,
    FindingTrackerCounts,
  } from '@provon/diagnostics/findings/store';
  import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';
  import type { ProjectConnectorRecord } from '@provon/api/connectors/types';
  import type { WebhookEndpoint } from '$lib/api/webhooks';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Ticket from '@lucide/svelte/icons/ticket';
  import Webhook from '@lucide/svelte/icons/webhook';
  import type { HandoffProvider } from './finding-handoff-providers';
  import { issueTrackerTarget, type IssueTrackerTarget } from './issue-tracker-links';
  import WebhooksPanel from './webhooks/WebhooksPanel.svelte';

  let {
    projectId,
    providers,
    connectors,
    trackerCounts,
    selectedTrackers,
    onSelectTracker,
    onConfigureTracker,
    onConfigureWebhook,
  }: {
    projectId: string;
    providers: readonly HandoffProvider[];
    connectors: readonly ProjectConnectorRecord[];
    /** Null while counts are loading or unavailable; rows then show no numbers. */
    trackerCounts: FindingFilterCounts['byTracker'] | null;
    selectedTrackers: readonly string[];
    /** Filter the Findings table to one tracker. */
    onSelectTracker: (provider: FindingWorkItemProvider) => void;
    /** Open the in-page setup dialog for a tracker. */
    onConfigureTracker: (provider: FindingWorkItemProvider) => void;
    /** Close the popover and open the webhook create/edit dialog; null creates. */
    onConfigureWebhook: (endpoint: WebhookEndpoint | null) => void;
  } = $props();

  interface TrackerRow {
    provider: HandoffProvider;
    connector: ProjectConnectorRecord;
    target: IssueTrackerTarget;
    counts: FindingTrackerCounts | null;
    broken: boolean;
  }

  let open = $state(false);
  let view = $state<'trackers' | 'webhooks'>('trackers');

  // Each opening starts on the tracker list.
  $effect(() => {
    if (open) view = 'trackers';
  });

  const connectorByKind = $derived(
    new Map(connectors.map((connector) => [connector.kind, connector])),
  );

  const rows = $derived<TrackerRow[]>(
    providers
      .flatMap((provider): TrackerRow[] => {
        const connector = connectorByKind.get(provider.kind);
        if (!connector?.enabled) return [];
        return [
          {
            provider,
            connector,
            target: issueTrackerTarget(connector),
            counts: trackerCounts ? (trackerCounts[provider.kind] ?? EMPTY_COUNTS) : null,
            broken: connector.status === 'error',
          },
        ];
      })
      // Trackers that need attention lead; otherwise keep catalog order.
      .sort((a, b) => attentionRank(b) - attentionRank(a)),
  );

  const unconnected = $derived(
    providers.filter((provider) => !connectorByKind.get(provider.kind)?.enabled),
  );

  const failingTotal = $derived(
    rows.reduce((sum, row) => sum + (row.broken ? 0 : (row.counts?.failing ?? 0)), 0),
  );
  const hasBrokenConnection = $derived(rows.some((row) => row.broken));

  const triggerLabel = $derived(
    rows.length === 0
      ? 'Connect an issue tracker'
      : failingTotal > 0
        ? `Issue trackers · ${failingTotal} failing`
        : hasBrokenConnection
          ? 'Issue trackers · connection needs attention'
          : 'Issue trackers',
  );

  const EMPTY_COUNTS: FindingTrackerCounts = { total: 0, inProgress: 0, toVerify: 0, failing: 0 };

  function attentionRank(row: TrackerRow): number {
    if (row.broken) return 0.5;
    return row.counts?.failing ?? 0;
  }

  function configureTracker(provider: FindingWorkItemProvider): void {
    open = false;
    onConfigureTracker(provider);
  }

  function selectTracker(provider: FindingWorkItemProvider): void {
    open = false;
    onSelectTracker(provider);
  }

  function showWebhooks(): void {
    view = 'webhooks';
  }

  function requestWebhookForm(endpoint: WebhookEndpoint | null): void {
    open = false;
    onConfigureWebhook(endpoint);
  }

  function emptyStateHint(kind: FindingWorkItemProvider): string {
    return kind === 'github' ? 'Auto-verifies merged PRs' : 'Syncs issue status';
  }
</script>

<Popover.Root bind:open>
  <Tooltip.Root disableCloseOnTriggerClick>
    <Tooltip.Trigger>
      {#snippet child({ props: tooltipProps })}
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button
              {...tooltipProps}
              {...props}
              variant="ghost"
              size="icon-lg"
              class="relative mr-1 w-auto min-w-8 shrink-0 px-1.5 text-muted-foreground hover:text-foreground"
              aria-label={triggerLabel}
            >
              {#if rows.length === 0}
                <Ticket class="size-3.5" />
              {:else}
                <span class="flex items-center" aria-hidden="true">
                  {#each rows.slice(0, 2) as row, index (row.provider.kind)}
                    <span
                      class="flex size-4 items-center justify-center rounded-sm bg-background ring-2 ring-background {index > 0
                        ? '-ml-1.5'
                        : ''}"
                    >
                      <img src={row.provider.icon} alt="" class="size-3.5" />
                    </span>
                  {/each}
                  {#if rows.length > 2}
                    <span class="ml-0.5 text-micro font-semibold text-muted-foreground">
                      +{rows.length - 2}
                    </span>
                  {/if}
                </span>
              {/if}
              {#if failingTotal > 0}
                <span
                  class="absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-micro font-medium leading-none text-white tabular-nums"
                  aria-hidden="true"
                >
                  {failingTotal}
                </span>
              {:else if hasBrokenConnection}
                <span
                  class="absolute -top-0.5 -right-0.5 inline-flex size-3.5 items-center justify-center rounded-full bg-warning text-micro font-semibold leading-none text-warning-foreground"
                  aria-hidden="true"
                >
                  !
                </span>
              {/if}
            </Button>
          {/snippet}
        </Popover.Trigger>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">
      {triggerLabel}
    </Tooltip.Content>
  </Tooltip.Root>

  <Popover.Content
    align="end"
    sideOffset={8}
    class="w-[372px] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-lg border-border p-0"
  >
    {#if view === 'trackers'}
    <div class="px-3 pb-2 pt-2.5">
      <div class="text-label font-semibold text-foreground">Issue trackers</div>
      <div class="mt-0.5 text-caption text-muted-foreground">
        {#if rows.length === 0}
          Hand off a confirmed finding as an issue. Provon syncs its status back and closes the
          loop when it's fixed.
        {:else}
          Confirmed findings become issues here. Status syncs back to Provon.
        {/if}
      </div>
    </div>

    {#if rows.length === 0}
      <div class="grid grid-cols-2 gap-1.5 px-3 pb-3">
        {#each providers as provider (provider.kind)}
          <button
            type="button"
            class="flex items-center gap-2 rounded-md border border-border px-2 py-2 text-left text-label font-medium text-foreground hover:bg-muted/60"
            onclick={() => configureTracker(provider.kind)}
          >
            <img src={provider.icon} alt="" class="size-4 shrink-0" />
            <span class="min-w-0">
              {provider.name}
              <span class="block text-micro font-normal text-muted-foreground">
                {emptyStateHint(provider.kind)}
              </span>
            </span>
          </button>
        {/each}
      </div>
    {:else}
      <ul class="m-0 list-none px-1.5 pb-1.5">
        {#each rows as row (row.provider.kind)}
          {@const selected = selectedTrackers.includes(row.provider.kind)}
          <li
            class="group flex items-center gap-1 rounded-md {selected
              ? 'bg-muted/60'
              : 'hover:bg-muted/50'}"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-2 text-left"
              aria-pressed={selected}
              aria-label={`Show findings handed off to ${row.provider.name}`}
              onclick={() => selectTracker(row.provider.kind)}
            >
              <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/50">
                <img src={row.provider.icon} alt="" class="size-3.5" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex items-baseline gap-1.5">
                  <span class="text-label font-medium text-foreground">{row.provider.name}</span>
                  {#if row.target.destination}
                    <span class="truncate font-mono text-caption text-muted-foreground">
                      {row.target.destination}
                    </span>
                  {/if}
                </span>
                <span class="mt-px block truncate text-caption text-muted-foreground tabular-nums">
                  {#if row.broken}
                    <span class="font-medium text-warning-muted-foreground">Connection failed</span>
                    {#if row.connector.lastError}· {row.connector.lastError}{/if}
                  {:else if !row.target.destination}
                    <span class="font-medium text-warning-muted-foreground">
                      No default destination
                    </span>
                  {:else if row.counts}
                    {row.counts.inProgress} in progress · {row.counts.toVerify} to verify{#if row.counts.failing > 0}
                      · <span class="font-medium text-destructive">{row.counts.failing} failing</span>{/if}
                  {:else}
                    —
                  {/if}
                </span>
              </span>
            </button>
            {#if row.broken}
              <Button
                type="button"
                onclick={() => configureTracker(row.provider.kind)}
                variant="outline"
                size="sm"
                class="mr-1.5 h-6 shrink-0 px-2 text-caption"
              >
                Reconnect
              </Button>
            {:else if !row.target.destination}
              <Button
                type="button"
                onclick={() => configureTracker(row.provider.kind)}
                variant="outline"
                size="sm"
                class="mr-1.5 h-6 shrink-0 px-2 text-caption"
              >
                Set default
              </Button>
            {:else if row.target.issuesUrl}
              <a
                href={row.target.issuesUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground hover:ring-1 hover:ring-border"
                aria-label={`Open Provon issues in ${row.provider.name}`}
                title={`Open Provon issues in ${row.provider.name}`}
              >
                <ExternalLink class="size-3.5" />
              </a>
            {/if}
          </li>
        {/each}
      </ul>

      {#if unconnected.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2">
          <span class="text-caption text-muted-foreground">Add</span>
          {#each unconnected as provider (provider.kind)}
            {@const paused = connectorByKind.has(provider.kind)}
            <button
              type="button"
              onclick={() => configureTracker(provider.kind)}
              class="inline-flex h-6 items-center gap-1.5 rounded-md border border-dashed border-border px-2 text-caption text-foreground hover:border-solid hover:bg-muted/50"
            >
              <img src={provider.icon} alt="" class="size-3" />
              {provider.name}
              {#if paused}<span class="text-muted-foreground">Paused</span>{/if}
            </button>
          {/each}
        </div>
      {/if}
    {/if}

    <div
      class="flex items-center justify-between gap-2 border-t border-border px-3 py-1.5 text-caption text-muted-foreground"
    >
      <span>Counts follow the selected time range</span>
      <button
        type="button"
        onclick={showWebhooks}
        class="-mr-1 inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        aria-label="Manage Finding webhooks"
      >
        <Webhook class="size-3" />
        Webhooks
      </button>
    </div>
    {:else}
      <WebhooksPanel
        {projectId}
        onBack={() => (view = 'trackers')}
        onRequestForm={requestWebhookForm}
      />
    {/if}
  </Popover.Content>
</Popover.Root>
