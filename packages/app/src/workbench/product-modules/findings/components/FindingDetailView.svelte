<script lang="ts">
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { formatDate } from '$lib/utils/format';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { findingActionState } from './finding-actions';
  import { evidenceSessionHref } from './finding-evidence-links';
  import {
    findingSeverityBadgeVariant,
    findingSeverityLabel,
  } from './finding-severity';
  import { findingTypeLabel } from './finding-stage-model';
  import {
    findingObservationRoleBadge,
    findingRootRelation,
    findingSymptomRelations,
    reviewStatusBadgeVariant,
    sortReviewHistoryDesc,
  } from './finding-causal-model';
  import { findingDismissalReasonLabel } from './finding-dismissal';
  import { findingStageIcon } from './finding-stage-icons';
  import { handoffProviderIcon, handoffProviderName, type HandoffProvider } from './finding-handoff-providers';
  import type { FindingWithWorkItem as Finding } from '@provon/checks/findings/views';
  import {
    getFindingOccurrenceDetectionCount,
    getFindingOccurrenceLastDetectedAt,
  } from '@provon/checks/findings/occurrences';
  import type { FindingWorkItemProvider } from '@provon/checks/work-items';
  import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Play from '@lucide/svelte/icons/play';
  import History from '@lucide/svelte/icons/history';
  import Lightbulb from '@lucide/svelte/icons/lightbulb';
  import Link2 from '@lucide/svelte/icons/link-2';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import MapPin from '@lucide/svelte/icons/map-pin';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import Repeat from '@lucide/svelte/icons/repeat';
  import Send from '@lucide/svelte/icons/send';
  import X from '@lucide/svelte/icons/x';

  let {
    finding,
    projectSlug,
    handoffProviders,
    connectedProviderKinds,
    busy = false,
    presentation,
    detailHref = null,
    onClose = null,
    onConfirm,
    onDismiss,
    onResolve,
    onReopen,
    onHandoff,
    onRetryWorkItem,
    onReplaceWorkItem,
    onAbandonWorkItem,
    onSyncWorkItem,
    onOpenConversation,
    onOpenCausalFinding,
    onConfigureTracker,
  }: {
    finding: Finding;
    projectSlug: string;
    handoffProviders: HandoffProvider[];
    connectedProviderKinds: ReadonlySet<FindingWorkItemProvider>;
    busy?: boolean;
    presentation: 'page' | 'drawer';
    /** Permalink to the standalone finding page (drawer presentation only). */
    detailHref?: string | null;
    onClose?: (() => void) | null;
    onConfirm: (finding: Finding) => void;
    onDismiss: (finding: Finding) => void;
    onResolve: (finding: Finding) => void;
    onReopen: (finding: Finding) => void;
    onHandoff: (finding: Finding, provider: FindingWorkItemProvider) => void;
    onRetryWorkItem: (finding: Finding) => void;
    onReplaceWorkItem: (finding: Finding, provider: FindingWorkItemProvider) => void;
    onAbandonWorkItem: (finding: Finding) => void;
    onSyncWorkItem: (finding: Finding) => void;
    onOpenConversation?: (conversationId: string, traceId: string | null) => void;
    /** Open a related current observation by its persisted Finding id. */
    onOpenCausalFinding?: (findingId: string) => void;
    /** Open the in-page issue tracker setup for a provider. */
    onConfigureTracker: (provider: FindingWorkItemProvider) => void;
  } = $props();

  const connectedHandoffProviders = $derived(
    handoffProviders.filter((provider) => connectedProviderKinds.has(provider.kind)),
  );
  const actions = $derived(findingActionState(finding, connectedProviderKinds));
  const handoff = $derived(finding.handoff);
  const workItem = $derived(finding.workItem);
  const typeLabel = $derived(findingTypeLabel(finding));
  const HeaderIcon = $derived(findingStageIcon(finding));

  const admissionSourceLabel = $derived(
    finding.admissionSource === 'model' ? 'Model reviewed' : 'Deterministic',
  );

  const RELATED_CONVERSATION_PREVIEW_LIMIT = 4;
  let showAllConversations = $state(false);
  const relatedConversations = $derived(finding.conversationOccurrences ?? []);
  const visibleConversations = $derived(
    showAllConversations
      ? relatedConversations
      : relatedConversations.slice(0, RELATED_CONVERSATION_PREVIEW_LIMIT),
  );

  const impactCount = $derived(relatedConversations.length);

  // Causal presentation. The product role is already decided by the pipeline;
  // here we only surface the relationships the API returns.
  const causalBadge = $derived(findingObservationRoleBadge(finding.observationRole));
  const rootRelation = $derived(findingRootRelation(finding));
  const symptomRelations = $derived(findingSymptomRelations(finding));
  const reviewHistoryEntries = $derived(sortReviewHistoryDesc(finding.reviewHistory ?? []));
  let showSymptoms = $state(true);
  let showReviewHistory = $state(true);

  function capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function reviewStatusLabel(): string {
    return capitalize(finding.reviewStatus.replace(/_/g, ' '));
  }

  function workItemStatusLabel(): string {
    if (handoff?.status === 'pending') return 'Creating';
    if (handoff?.status === 'failed') return 'Creation failed';
    if (!workItem) return '';
    if (workItem.syncStatus === 'error') return 'Sync error';
    if (workItem.status === 'doing') return 'Doing';
    if (workItem.status === 'done') return 'Done';
    if (workItem.status === 'canceled') return 'Canceled';
    if (workItem.status === 'todo') return 'To do';
    return 'Unknown';
  }

  function workItemBadgeVariant(): 'error' | 'success' | 'warning' | 'secondary' {
    if (handoff?.status === 'failed') return 'error';
    if (!workItem) return 'secondary';
    if (workItem.syncStatus === 'error') return 'error';
    if (workItem.status === 'done') return 'success';
    if (workItem.status === 'canceled') return 'warning';
    return 'secondary';
  }

  function locationSummary(): string | null {
    const location =
      finding.checkAnchor ?? finding.evidence.find((item) => item.location)?.location;
    if (!location) return null;
    const parts = [
      location.conversationId ? `Conversation ${location.conversationId}` : '',
      location.spanId ? `Span ${location.spanId}` : '',
      location.stepIndex != null ? `Step ${location.stepIndex}` : '',
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  const location = $derived(locationSummary());

  interface DetailFact {
    label: string;
    value?: string;
    severity?: boolean;
  }

  const detailFacts = $derived<DetailFact[]>([
    { label: 'Severity', severity: true },
    { label: 'Impact', value: `${impactCount} conversation${impactCount === 1 ? '' : 's'}` },
    { label: 'Confidence', value: `${Math.round(finding.checkConfidence * 100)}%` },
    { label: 'Category', value: typeLabel },
    { label: 'Source', value: admissionSourceLabel },
    { label: 'Review decision', value: reviewStatusLabel() },
    ...(finding.dismissalReason
      ? [{ label: 'Ignore reason', value: findingDismissalReasonLabel(finding.dismissalReason) ?? 'Other' }]
      : []),
    { label: 'First seen', value: formatDate(finding.firstSeenAt) },
    { label: 'Last seen', value: formatDate(finding.lastSeenAt) },
  ]);
</script>

<div
  class="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden {presentation ===
  'page'
    ? 'gap-6 bg-background'
    : 'bg-card'}"
>
  {#if presentation === 'page'}
    <div class="flex shrink-0 items-center gap-2.5">
      <span
        class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground"
      >
        <HeaderIcon class="size-3.5" />
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <h1 class="min-w-0 truncate text-title-lg font-medium text-foreground">
          {finding.title || 'Untitled finding'}
        </h1>
        <Badge
          variant={findingSeverityBadgeVariant(finding.severity)}
          class="shrink-0 font-normal"
        >
          {findingSeverityLabel(finding.severity)}
        </Badge>
        {#if causalBadge}
          <Badge variant={causalBadge.variant} class="shrink-0 font-normal">
            {causalBadge.label}
          </Badge>
        {/if}
      </div>
      <span class="hidden shrink-0 text-caption text-muted-foreground sm:inline">{typeLabel}</span>
    </div>
  {/if}

  <div
    class="flex min-h-0 flex-1 flex-col overflow-hidden {presentation === 'page'
      ? 'rounded-lg border border-border bg-card'
      : ''}"
  >
    {#if presentation === 'drawer'}
      <!-- Drawer title strip: the standalone page renders this as its page header -->
      <div class="flex h-11 min-h-11 shrink-0 items-center gap-2.5 border-b border-border px-3">
        <span
          class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
        >
          <HeaderIcon class="size-3.5" />
        </span>
        <h2 class="min-w-0 truncate text-subhead font-semibold text-foreground">
          {finding.title || 'Untitled finding'}
        </h2>
        <Badge
          variant={findingSeverityBadgeVariant(finding.severity)}
          class="shrink-0 font-normal"
        >
          {findingSeverityLabel(finding.severity)}
        </Badge>
        {#if causalBadge}
          <Badge variant={causalBadge.variant} class="shrink-0 font-normal">
            {causalBadge.label}
          </Badge>
        {/if}
        <div class="ml-auto flex shrink-0 items-center gap-1">
          {#if detailHref}
            <Tooltip.Provider delayDuration={200}>
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon"
                      class="size-7"
                      href={detailHref}
                      aria-label="Open finding page"
                    >
                      <Maximize2 class="size-3.5" />
                    </Button>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="bottom" class="z-50">Open finding page</Tooltip.Content>
              </Tooltip.Root>
            </Tooltip.Provider>
          {/if}
          {#if onClose}
            <Tooltip.Provider delayDuration={200}>
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon"
                      class="size-7"
                      onclick={onClose}
                      aria-label="Close finding detail"
                    >
                      <X class="size-4" />
                    </Button>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="bottom" class="z-50">Close</Tooltip.Content>
              </Tooltip.Root>
            </Tooltip.Provider>
          {/if}
        </div>
      </div>
    {/if}

    <!-- Scrollable body: single vertical flow, no tab switching -->
    <div class="min-h-0 flex-1 overflow-y-auto bg-card">
      <div class="flex flex-col gap-4 p-4">
        <!-- Summary / Cause / Remediation: inline callouts -->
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

        {#if finding.observationRole === 'symptom' && rootRelation}
          <!-- This finding is a downstream consequence: point at its root. -->
          <div class="flex gap-2.5 rounded-md border border-border/40 bg-muted/10 p-3">
            <Link2 class="mt-0.5 size-4 shrink-0 text-info" />
            <div class="min-w-0 flex-1">
              <div class="text-label font-semibold text-foreground">Caused by</div>
              <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                {#if onOpenCausalFinding}
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 rounded text-label text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onclick={() => onOpenCausalFinding(rootRelation.rootFindingId)}
                    title="Open root cause finding"
                  >
                    <span class="text-label">Open root cause</span>
                    <ExternalLink class="size-3" />
                  </button>
                {:else}
                  <span class="text-label text-foreground">Related root finding</span>
                {/if}
                <span class="text-caption text-muted-foreground">
                  causes ·
                  {Math.round(rootRelation.confidence * 100)}% confidence
                </span>
              </div>
            </div>
          </div>
        {/if}

        {#if finding.observationRole === 'root' && symptomRelations.length > 0}
          <!-- Downstream symptoms this root cause produces. -->
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <button
              type="button"
              class="flex h-9 w-full items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onclick={() => (showSymptoms = !showSymptoms)}
            >
              <span class="text-caption font-semibold text-foreground">Related symptoms</span>
              <Badge variant="outline" class="ml-auto h-4 min-w-4 px-1.5 text-micro tabular-nums">
                {symptomRelations.length}
              </Badge>
              <ChevronDown class="size-3.5 shrink-0 text-muted-foreground transition-transform {showSymptoms ? '' : 'rotate-180'}" />
            </button>
            {#if showSymptoms}
              <div class="flex flex-col">
                {#each symptomRelations as edge, index (index)}
                  <div class="flex items-center gap-2 border-b border-border/50 px-3 py-2 last:border-b-0">
                    {#if onOpenCausalFinding}
                      <button
                        type="button"
                        class="inline-flex min-w-0 items-center gap-1 rounded text-label text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onclick={() => onOpenCausalFinding(edge.symptomFindingId)}
                        title="Open symptom finding"
                      >
                        <span class="truncate text-label">Open symptom</span>
                      </button>
                    {:else}
                      <span class="min-w-0 truncate text-label text-foreground">Related symptom</span>
                    {/if}
                    <span class="ml-auto shrink-0 text-micro tabular-nums text-muted-foreground">
                      causes ·
                      {Math.round(edge.confidence * 100)}%
                    </span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        <!-- Decision evidence comes before remediation so users can judge the recommendation. -->
        <!-- Evidence: inline, no tab switch needed -->
        {#if finding.evidence.length > 0}
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
              <span class="text-caption font-semibold text-foreground">Evidence</span>
              <Badge variant="outline" class="ml-auto h-4 min-w-4 px-1.5 text-micro tabular-nums">
                {finding.evidence.length}
              </Badge>
            </div>
            <div class="flex flex-col gap-2 p-3">
              {#each finding.evidence as item, index (index)}
                {@const evidenceUrl = evidenceSessionHref(projectSlug, item)}
                <div class="rounded-md border border-border/60 bg-muted/40 p-3">
                  <div class="flex min-w-0 items-center gap-2">
                    <span class="min-w-0 truncate text-label font-semibold text-foreground">
                      {item.title ?? item.ref}
                    </span>
                    <Badge variant="outline" class="shrink-0 capitalize text-micro">{item.kind}</Badge>
                    {#if evidenceUrl}
                      <a
                        class="ml-auto inline-flex shrink-0 items-center gap-1 text-caption text-primary hover:underline"
                        href={evidenceUrl}
                        target={item.url ? '_blank' : undefined}
                        rel={item.url ? 'noreferrer' : undefined}
                      >
                        {item.url ? 'Open' : 'View in trace'} <ExternalLink class="size-3" />
                      </a>
                    {/if}
                  </div>
                  {#if item.summary}
                    <p class="m-0 mt-1 text-caption leading-relaxed text-muted-foreground">{item.summary}</p>
                  {/if}
                  {#if item.location?.quotes?.length}
                    <p class="m-0 mt-2 border-l-2 border-border pl-2 text-caption italic leading-relaxed text-muted-foreground">
                      "{item.location.quotes[0].quote}"
                    </p>
                  {/if}
                </div>
              {/each}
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

        <!-- Key facts -->
        <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
          <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
            <span class="text-caption font-semibold text-foreground">Impact and status</span>
          </div>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-3 p-3 md:grid-cols-3">
            {#each detailFacts as fact (fact.label)}
              <div class="flex min-w-0 flex-col gap-0.5">
                <dt class="text-caption font-medium text-muted-foreground">
                  {fact.label}
                </dt>
                <dd class="m-0 text-label font-medium text-foreground">
                  {#if fact.severity}
                    <Badge
                      variant={findingSeverityBadgeVariant(finding.severity)}
                      class="h-5 px-2 text-caption font-medium"
                    >
                      {findingSeverityLabel(finding.severity)}
                    </Badge>
                  {:else}
                    {fact.value}
                  {/if}
                </dd>
              </div>
            {/each}
            {#if location}
              <div class="col-span-2 flex min-w-0 items-start gap-1.5 md:col-span-3">
                <MapPin class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate text-label text-muted-foreground" title={location}>{location}</span>
              </div>
            {/if}
          </dl>
        </div>

        <!-- Work item / handoff status -->
        {#if handoff && !workItem}
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <div class="flex min-h-9 flex-wrap items-center gap-2 bg-muted/40 px-3 py-1.5">
              <span class="flex size-6 shrink-0 items-center justify-center rounded border border-border bg-background">
                {#if handoffProviderIcon(handoffProviders, handoff.provider)}
                  <img
                    class="size-4"
                    src={handoffProviderIcon(handoffProviders, handoff.provider)}
                    alt=""
                    aria-hidden="true"
                  />
                {:else}
                  <Send class="size-3.5 text-muted-foreground" />
                {/if}
              </span>
              <span class="text-label font-semibold text-foreground">
                {handoffProviderName(handoffProviders, handoff.provider)}
              </span>
              <Badge variant={workItemBadgeVariant()} class="h-5 px-1.5 text-micro font-medium">
                {workItemStatusLabel()}
              </Badge>
              <div class="ml-auto flex shrink-0 items-center gap-1.5">
                {#if actions.canRetryHandoff}
                  <Button variant="outline" size="sm" class="h-6 px-2 text-caption" disabled={busy} onclick={() => onRetryWorkItem(finding)}>
                    Retry
                  </Button>
                {/if}
                {#if actions.canAbandonHandoff}
                  <Button variant="ghost" size="sm" class="h-6 px-2 text-caption text-muted-foreground" disabled={busy} onclick={() => onAbandonWorkItem(finding)}>
                    Abandon
                  </Button>
                {/if}
              </div>
            </div>
            {#if handoff.lastError}
              <p class="m-0 border-t border-border/50 px-3 py-2 text-caption text-destructive">{handoff.lastError}</p>
            {/if}
          </div>
        {:else if workItem}
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <div class="flex min-h-9 flex-wrap items-center gap-2 border-b border-border/50 bg-muted/40 px-3 py-1.5">
              <span class="flex size-6 shrink-0 items-center justify-center rounded border border-border bg-background">
                {#if handoffProviderIcon(handoffProviders, workItem.provider)}
                  <img
                    class="size-4"
                    src={handoffProviderIcon(handoffProviders, workItem.provider)}
                    alt=""
                    aria-hidden="true"
                  />
                {:else}
                  <Send class="size-3.5 text-muted-foreground" />
                {/if}
              </span>
              <span class="text-label font-semibold text-foreground">
                {handoffProviderName(handoffProviders, workItem.provider)}
              </span>
              <Badge variant={workItemBadgeVariant()} class="h-5 px-1.5 text-micro font-medium">
                {workItem.nativeStatusName ?? workItemStatusLabel()}
              </Badge>
              <span class="min-w-0 truncate font-mono text-caption text-muted-foreground">
                {workItem.externalKey ?? workItem.id}
              </span>
              {#if workItem.url}
                <a
                  class="inline-flex shrink-0 items-center gap-1 text-caption text-primary hover:underline"
                  href={workItem.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open <ExternalLink class="size-3" />
                </a>
              {/if}
              <div class="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {#if workItem.externalId && actions.providerConnected}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="h-6 px-2 text-caption"
                    disabled={busy}
                    onclick={() => onSyncWorkItem(finding)}
                  >
                    <Repeat class="size-3" /> Sync
                  </Button>
                {/if}
                {#if actions.canRetryHandoff}
                  <Button
                    variant="outline"
                    size="sm"
                    class="h-6 px-2 text-caption"
                    disabled={busy}
                    onclick={() => onRetryWorkItem(finding)}
                  >
                    Retry
                  </Button>
                {/if}
                {#if actions.canReplaceHandoff}
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <button
                          {...props}
                          type="button"
                          disabled={busy}
                          class="inline-flex h-6 items-center gap-1 rounded-md border border-input bg-background px-2 text-caption font-medium hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                        >
                          Replace <ChevronDown class="size-3" />
                        </button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end" class="w-44">
                      {#each connectedHandoffProviders as provider (provider.kind)}
                        <DropdownMenu.Item
                          class="cursor-pointer gap-2"
                          onclick={() => onReplaceWorkItem(finding, provider.kind)}
                        >
                          <img class="size-4" src={provider.icon} alt="" aria-hidden="true" />
                          {provider.name}
                        </DropdownMenu.Item>
                      {/each}
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                {/if}
                {#if actions.canAbandonHandoff}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="h-6 px-2 text-caption text-muted-foreground"
                    disabled={busy}
                    onclick={() => onAbandonWorkItem(finding)}
                  >
                    Abandon
                  </Button>
                {/if}
              </div>
            </div>
            {#if workItem.syncStatus === 'error' && workItem.lastError}
              <p class="m-0 px-3 py-2 text-caption text-destructive">{workItem.lastError}</p>
            {/if}
          </div>
        {/if}

        <!-- Related conversations -->
        {#if relatedConversations.length > 0}
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <div class="flex h-9 items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3">
              <MessageSquare class="size-3 text-muted-foreground" />
              <span class="text-caption font-semibold text-foreground">Affected conversations</span>
              <Badge variant="outline" class="ml-auto h-4 min-w-4 px-1.5 text-micro tabular-nums">
                {relatedConversations.length}
              </Badge>
            </div>
            <div class="flex flex-col">
              {#each visibleConversations as occurrence (occurrence.conversationId)}
                {@const sessionUrl = occurrence.conversationId
                  ? workspaceProjectRoutes.session(projectSlug, occurrence.conversationId)
                  : null}
                {@const detectionCount = getFindingOccurrenceDetectionCount(occurrence)}
                <div
                  class="flex items-center gap-2 border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-muted/40"
                >
                  <button
                    type="button"
                    class="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onclick={() => onOpenConversation?.(occurrence.conversationId, occurrence.latestTraceId)}
                    title="Open conversation detail"
                  >
                    <code class="min-w-0 truncate font-mono text-label text-foreground">
                      {occurrence.conversationId}
                    </code>
                    {#if detectionCount > 1}
                      <Badge
                        variant="outline"
                        class="h-4 shrink-0 px-1.5 text-micro tabular-nums"
                      >
                        ×{detectionCount}
                      </Badge>
                    {/if}
                  </button>
                  <span
                    class="shrink-0 text-micro tabular-nums text-muted-foreground"
                    title="Last seen"
                  >
                    {formatDate(getFindingOccurrenceLastDetectedAt(occurrence))}
                  </span>
                  {#if sessionUrl}
                    <a
                      class="inline-flex shrink-0 items-center gap-1 text-caption text-primary hover:underline"
                      href={sessionUrl}
                      title="Open session"
                    >
                      Session <ExternalLink class="size-3" />
                    </a>
                  {/if}
                </div>
              {/each}
            </div>
            {#if relatedConversations.length > RELATED_CONVERSATION_PREVIEW_LIMIT}
              <button
                type="button"
                class="flex w-full items-center justify-center gap-1 border-t border-border/50 bg-background/40 py-1.5 text-caption text-primary hover:bg-muted/40"
                onclick={() => (showAllConversations = !showAllConversations)}
              >
                {showAllConversations
                  ? 'Show less'
                  : `Show all ${relatedConversations.length}`}
              </button>
            {/if}
          </div>
        {/if}

        <!-- Review history: every reviewStatus/dismissalReason transition, newest first. -->
        {#if reviewHistoryEntries.length > 0}
          <div class="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
            <button
              type="button"
              class="flex h-9 w-full items-center gap-1.5 border-b border-border/50 bg-muted/40 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onclick={() => (showReviewHistory = !showReviewHistory)}
            >
              <History class="size-3 shrink-0 text-muted-foreground" />
              <span class="text-caption font-semibold text-foreground">Review history</span>
              <Badge variant="outline" class="ml-auto h-4 min-w-4 px-1.5 text-micro tabular-nums">
                {reviewHistoryEntries.length}
              </Badge>
              <ChevronDown class="size-3.5 shrink-0 text-muted-foreground transition-transform {showReviewHistory ? '' : 'rotate-180'}" />
            </button>
            {#if showReviewHistory}
              <div class="flex flex-col p-3">
                {#each reviewHistoryEntries as entry, index (entry.id)}
                  <div class="border-l-2 {index === 0 ? 'border-primary/40' : 'border-border'} pb-3 pl-3 last:pb-0">
                    <div class="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={reviewStatusBadgeVariant(entry.reviewStatus)}
                        class="h-4 px-1.5 text-micro capitalize"
                      >
                        {entry.reviewStatus.replace(/_/g, ' ')}
                      </Badge>
                      <span class="text-micro tabular-nums text-muted-foreground">
                        {formatDate(entry.reviewedAt)}
                      </span>
                    </div>
                    {#if entry.dismissalReason}
                      <p class="m-0 mt-1 text-caption text-muted-foreground">
                        Reason: {findingDismissalReasonLabel(entry.dismissalReason) ?? entry.dismissalReason}
                      </p>
                    {/if}
                    {#if entry.note}
                      <p class="m-0 mt-1 text-caption leading-relaxed text-muted-foreground">{entry.note}</p>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

      </div>
    </div>

    <!-- Workflow action footer -->
    <div class="flex flex-none flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-4 py-3">
      {#if finding.reviewStatus !== 'dismissed' && !workItem}
        {#if connectedHandoffProviders.length === 0}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-3 text-label font-medium text-foreground hover:bg-muted/50"
                >
                  <Send class="size-3.5" /> Connect issue tracker <ChevronDown class="size-3" />
                </button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" class="w-44">
              {#each handoffProviders as provider (provider.kind)}
                <DropdownMenu.Item
                  class="cursor-pointer gap-2"
                  onclick={() => onConfigureTracker(provider.kind)}
                >
                  <img class="size-4" src={provider.icon} alt="" aria-hidden="true" />
                  {provider.name}
                </DropdownMenu.Item>
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {:else if connectedHandoffProviders.length === 1}
          <Button
            size="sm"
            class="h-7 gap-1.5 text-label"
            disabled={busy}
            onclick={() => onHandoff(finding, connectedHandoffProviders[0]!.kind)}
          >
            {#if busy}
              <LoaderCircle class="size-3.5 animate-spin" />
            {:else}
              <Send class="size-3.5" />
            {/if}
            Create repair task
          </Button>
        {:else}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  disabled={busy}
                  class="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-3 text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Send class="size-3.5" /> Create repair task <ChevronDown class="size-3" />
                </button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" class="w-44">
              {#each connectedHandoffProviders as provider (provider.kind)}
                <DropdownMenu.Item
                  class="cursor-pointer gap-2"
                  onclick={() => onHandoff(finding, provider.kind)}
                >
                  <img class="size-4" src={provider.icon} alt="" aria-hidden="true" />
                  {provider.name}
                </DropdownMenu.Item>
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/if}

      <div class="ml-auto flex items-center gap-1.5">
        {#if actions.canResolveManually && !workItem}
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 text-label text-muted-foreground"
            disabled={busy}
            onclick={() => onResolve(finding)}
          >
            <ClipboardCheck class="size-3.5" /> Verify fixed manually
          </Button>
        {:else if finding.resolutionStatus === 'resolved' && !workItem}
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 text-label text-muted-foreground"
            disabled={busy}
            onclick={() => onReopen(finding)}
          >
            <Repeat class="size-3.5" /> Reopen issue
          </Button>
        {/if}
        {#if finding.resolutionStatus === 'awaiting_verification'}
          <Button
            variant="outline"
            size="sm"
            class="h-7 gap-1.5 text-label"
            disabled={busy}
            onclick={() => onResolve(finding)}
          >
            <Check class="size-3.5" /> Verify fix
          </Button>
        {/if}
        <Button
          variant="outline"
          size="sm"
          class="h-7 gap-1.5 text-label"
          href={workspaceProjectRoutes.home(projectSlug, {
            search: `finding=${encodeURIComponent(finding.id)}`,
          })}
        >
          <Play class="size-3.5" /> Dispatch task
        </Button>
        <Button
          variant="ghost"
          size="sm"
          class="h-7 gap-1.5 text-label text-muted-foreground"
          disabled={busy || !actions.canDismiss}
          onclick={() => onDismiss(finding)}
        >
          <X class="size-3.5" /> Ignore
        </Button>
        <Button
          variant="outline"
          size="sm"
          class="h-7 gap-1.5 text-label"
          disabled={busy || !actions.canConfirm}
          onclick={() => onConfirm(finding)}
        >
          <Check class="size-3.5" />
          {finding.reviewStatus === 'confirmed' ? 'Confirmed ✓' : 'Mark correct'}
        </Button>
      </div>
    </div>
  </div>
</div>
