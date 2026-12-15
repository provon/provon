<script lang="ts">
  import { page } from '$app/state';
  import { goto, replaceState } from '$app/navigation';
  import { apiClient } from '$lib/api/browser-client';
  import {
    abandonFindingHandoff,
    startFindingHandoff,
    enqueueDiagnosticRuleBackfill,
    getFinding,
    getFindingFilterCounts,
    getFindingStats,
    listDiagnosticRules,
    listFindings,
    replaceFindingWorkItem,
    retryFindingHandoff,
    syncFindingWorkItem,
    updateFinding,
  } from '$lib/api/diagnostics';
  import { listProjectConnectors } from '$lib/api/project-connectors';
  import { getGatewayModelSelectionManifest } from '$lib/api/gateway';
  import { ApiError } from '$lib/api/errors';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import TimeRangeSelect from '$lib/components/ui/time-range-select/TimeRangeSelect.svelte';
  import { consoleTimeRangePresets, hasExplicitTimeRange } from '$lib/preferences/time-range-preference';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import EntityDataTable from '$lib/components/data-views/EntityDataTable.svelte';
  import PageToolbar from '$lib/components/shell/PageToolbar.svelte';
  import ToolbarScrollTrack from '$lib/components/shell/ToolbarScrollTrack.svelte';
  import VolumeVisibilityToggle from '$lib/components/data-views/VolumeVisibilityToggle.svelte';
  import VolumeVisibilityMenuItem from '$lib/components/data-views/VolumeVisibilityMenuItem.svelte';
  import PresetViewTabs, {
    type PresetView,
  } from '$lib/components/data-views/PresetViewTabs.svelte';
  import ConsoleLayout, {
    type ConsoleViewState,
  } from '$lib/components/data-views/ConsoleLayout.svelte';
  import FacetedFilterSidebar from '$lib/components/data-views/FacetedFilterSidebar.svelte';
  import type {
    ActiveFilterSummary,
    ColumnSpec,
    FacetState,
    FilterOption,
  } from '$lib/components/data-views/types';
  import {
    buildActiveFilterSummaries,
    removeActiveFilterFromState,
  } from '$lib/components/data-views/filter-model';
  import FindingDrawer from '../../../../components/FindingDrawer.svelte';
  import FindingHoverPreview from '../../../../components/FindingHoverPreview.svelte';
  import FindingDismissDialog from '../../../../components/FindingDismissDialog.svelte';
  import FindingStatsChart from '../../../../components/FindingStatsChart.svelte';
  import FindingOccurrenceSparkline from '../../../../components/FindingOccurrenceSparkline.svelte';
  import DiagnosticRulesDrawer from '../../../../components/DiagnosticRulesDrawer.svelte';
  import { mergeReviewModelOptions } from '../../../../components/review-model-options';
  import IssueTrackerPopover from '../../../../components/IssueTrackerPopover.svelte';
  import IssueTrackerSetupDialog from '../../../../components/IssueTrackerSetupDialog.svelte';
  import WebhookFormDialog from '../../../../components/webhooks/WebhookFormDialog.svelte';
  import type { WebhookEndpoint } from '$lib/api/webhooks';
  import { getIssueTrackerDefinition, type IssueTrackerKind } from '../../../../components/issue-tracker-setup';
  import {
    getFindingLifecycleStage,
    buildFindingQueueCards,
    normalizeFindingQueueView,
    type FindingQueueView,
  } from '../../../../components/finding-queue-model';
  import {
    findingSeverityBadgeVariant,
    findingSeverityLabel,
  } from '../../../../components/finding-severity';
  import {
    findingStageLabels,
    findingTypeLabel,
  } from '../../../../components/finding-stage-model';
  import { iconForFinding } from '../../../../components/finding-stage-icons';
  import {
    findingHandoffProviders,
    handoffProviderName,
  } from '../../../../components/finding-handoff-providers';
  import { conversationTraceStub } from '$lib/observability/conversation-trace-stub';
  import TraceDetailDrawer from '../../../../../observability/components/traces/TraceDetailDrawer.svelte';
  import type { TraceListItem } from '$lib/api/observability-read-model';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import { formatDate } from '$lib/utils/format';
  import type { load } from './page';
  import type { Component } from 'svelte';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import type { FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
  import type { FindingDismissalReason, FindingSeverity } from '@provon/diagnostics/types';
  import {
    getLatestFindingConversationOccurrence,
    getFindingOccurrenceLastDetectedAt,
  } from '@provon/diagnostics/findings/occurrences';
  import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';
  import type { FindingFilterCounts, FindingTracker } from '@provon/diagnostics/findings/store';
  import type { FindingStats } from '@provon/diagnostics/findings/stats';
  import type {
    FindingListItemWithWorkItem as Finding,
    FindingWithWorkItem as FindingDetail,
  } from '@provon/diagnostics/findings/views';
  import type { ProjectConnectorRecord } from '@provon/connectors/types';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import {
    defaultTimeRange,
    normalizeTimeRangeValue,
    resolveTimeRange,
  } from '@provon/observability/time-range';
  import Activity from '@lucide/svelte/icons/activity';
  import Check from '@lucide/svelte/icons/check';
  import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Layers from '@lucide/svelte/icons/layers';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import CalendarPlus from '@lucide/svelte/icons/calendar-plus';
  import CircleSlash from '@lucide/svelte/icons/circle-slash';
  import Clock from '@lucide/svelte/icons/clock';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import History from '@lucide/svelte/icons/history';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import ScanSearch from '@lucide/svelte/icons/scan-search';
  import Send from '@lucide/svelte/icons/send';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import X from '@lucide/svelte/icons/x';
  import { untrack } from 'svelte';
  import * as Select from '$lib/components/ui/select';
  import {
    buildFindingClusterGroups,
    CONFIDENCE_THRESHOLDS,
    formatConfidence,
    type FindingClusterGroup,
    parseMinConfidence,
  } from '../../../../components/finding-cluster-model';
  import {
    buildCausalGrouping,
    findingObservationRoleBadge,
    isNestedSymptom,
    nestedSymptomCount,
  } from '../../../../components/finding-causal-model';
  import { fly } from 'svelte/transition';
  import { toast } from 'svelte-sonner';

  type PageData = Awaited<ReturnType<typeof load>>;

  type FindingRow =
    | { key: string; kind: 'finding'; finding: Finding }
    | { key: string; kind: 'cluster'; cluster: FindingClusterGroup };

  const columns: ColumnSpec<FindingRow>[] = [
    { id: 'title', label: 'Finding', defaultVisible: true, size: 260 },
    { id: 'category', label: 'Category', defaultVisible: true, size: 140 },
    { id: 'severity', label: 'Severity', defaultVisible: true, size: 96 },
    { id: 'impact', label: 'Impact', defaultVisible: true, size: 90, numeric: true },
    { id: 'trend', label: 'Occurrences', defaultVisible: true, size: 120 },
    { id: 'status', label: 'Status', defaultVisible: true, size: 150 },
    { id: 'issue', label: 'Issue', defaultVisible: true, size: 150 },
    { id: 'conversation', label: 'Conversation', defaultVisible: false, size: 150 },
    { id: 'lastSeenAt', label: 'Last seen', defaultVisible: true, size: 112 },
    { id: 'firstSeenAt', label: 'First seen', defaultVisible: false, size: 112 },
    { id: 'createdAt', label: 'Created', defaultVisible: false, size: 112 },
  ];

  const handoffProviders = findingHandoffProviders;
  const stageLabels = findingStageLabels;

  type IconComponent = Component<{ class?: string }>;

  interface StatusVisual {
    icon: IconComponent;
    containerClass: string;
    label: string;
    /** Granular sub-state (external issue state / regression), shown in tooltip. */
    detail: string | null;
    /** Transient problem (tracker sync failure) flagged beside the stage. */
    hasAlert: boolean;
  }

  /**
   * User-facing lifecycle stage label. The coarse queue (Active/Resolved/Ignored)
   * is what the header cards filter on; this column shows the detailed stage.
   */
  function findingStatusVisual(finding: Finding): StatusVisual {
    const stage = getFindingLifecycleStage(finding);
    const workItem = finding.workItem;
    const syncError = workItem?.syncStatus === 'error';
    const detail = syncError
      ? 'Tracker sync error'
      : finding.resolutionStatus === 'regressed'
        ? 'Reopened after fix'
        : workItem && (stage === 'in_repair' || stage === 'verify')
          ? workItemStatusLabel(finding)
          : null;

    switch (stage) {
      case 'dismissed':
        return { icon: CircleSlash, containerClass: 'bg-muted text-muted-foreground', label: 'Ignored', detail, hasAlert: syncError };
      case 'resolved':
        return { icon: CheckCircle2, containerClass: 'bg-success-muted text-success-muted-foreground', label: 'Resolved', detail, hasAlert: syncError };
      case 'verify':
        return { icon: Clock, containerClass: 'bg-warning/10 text-warning', label: 'Awaiting verification', detail, hasAlert: syncError };
      case 'in_repair':
        return {
          icon: Send,
          containerClass: syncError ? 'bg-destructive/10 text-destructive' : 'bg-info-muted text-info-muted-foreground',
          label: 'In repair',
          detail,
          hasAlert: syncError,
        };
      case 'action_needed':
        return { icon: Check, containerClass: 'bg-warning/10 text-warning-muted-foreground', label: 'Action needed', detail, hasAlert: false };
      case 'needs_review':
      default:
        return { icon: CircleHelp, containerClass: 'bg-muted text-muted-foreground', label: 'Needs review', detail, hasAlert: false };
    }
  }

  /** Impact: number of distinct conversations affected by this finding. */
  function findingImpactCount(finding: Finding): number {
    return finding.conversationOccurrences?.length ?? 0;
  }

  function columnIcon(columnId: string): IconComponent {
    if (columnId === 'title') return ScanSearch;
    if (columnId === 'category') return ScanSearch;
    if (columnId === 'severity') return ShieldAlert;
    if (columnId === 'impact') return MessageSquare;
    if (columnId === 'trend') return Activity;
    if (columnId === 'status') return CheckCircle2;
    if (columnId === 'issue') return ExternalLink;
    if (columnId === 'conversation') return MessageSquare;
    if (columnId === 'lastSeenAt') return Clock;
    if (columnId === 'firstSeenAt') return History;
    if (columnId === 'createdAt') return CalendarPlus;
    return Activity;
  }

  let { data }: { data: PageData } = $props();

  let findings = $state<Finding[]>(untrack(() => [...data.findings]));
  let selectedFinding = $state<FindingDetail | null>(null);
  let selectedFindingLoading = $state(false);
  let selectedFindingError = $state<string | null>(null);
  let findingFilterCounts = $state<FindingFilterCounts | null>(untrack(() => data.initialFindingFilterCounts ?? null));
  let findingFilterCountsError = $state<string | null>(untrack(() => data.initialFindingFilterCountsError ?? null));
  let diagnosticRules = $state<DiagnosticRule[]>(
    untrack(() => [...(data.initialDiagnosticRules ?? [])]),
  );
  let diagnosticControlsError = $state<string | null>(
    untrack(() => data.initialDiagnosticControlsError ?? null),
  );
  let reviewModelOptions = $state<GatewayModelOption[]>([]);
  let loadingMore = $state(false);
  let refreshingFindings = $state(false);
  let findingsError = $state<string | null>(untrack(() => data.findingsError));
  let nextFindingsCursor = $state<string | null>(untrack(() => data.nextFindingsCursor));
  let connectors = $state<ProjectConnectorRecord[]>([]);
  let setupTrackerKind = $state<IssueTrackerKind | null>(null);
  let trackerSetupOpen = $state(false);
  let webhookFormOpen = $state(false);
  let webhookFormEndpoint = $state<WebhookEndpoint | null>(null);
  let lastTrackerAuthSignature = $state('');
  let diagnosticControlsProjectId = $state<string | null>(null);
  let queuingInitialScan = $state(false);

  // UI state
  let searchText = $state<string>(untrack(() => data.initialSearchText ?? ''));
  let dateRange = $state<string>(untrack(() => data.initialDateRange ?? defaultTimeRange));
  // A range on the URL (deep link / shared link / back-forward) wins over the
  // remembered analysis window.
  const urlHasExplicitRange = $derived(hasExplicitTimeRange(page.url.searchParams, ['range']));
  let selectedQueue = $state<FindingQueueView>(untrack(() => data.initialQueue ?? 'active'));
  let showFilters = $state(false);
  let showFindingVolume = $state(true);
  let facetState = $state<FacetState>(
    untrack(() => ({
      severity: [...(data.initialSeverities ?? [])],
      stage: [...(data.initialStages ?? [])],
      tracker: [...(data.initialTrackers ?? [])],
    })),
  );
  let selectedRowKeys = $state<string[]>([]);
  let selectedFindingId = $state<string | null>(page.url.searchParams.get('finding'));
  let visibleColumnIds = $state(columns.filter((c) => c.defaultVisible).map((c) => c.id));
  let columnOrderIds = $state(columns.map((c) => c.id));
  let activeFindingPreviewKey = $state<string | null>(null);
  let openedConversationTrace = $state<TraceListItem | null>(null);
  let dismissDialogOpen = $state(false);
  let pendingDismissFindings = $state<Finding[]>([]);
  let minConfidence = $state<number | null>(untrack(() => data.initialMinConfidence ?? null));
  let clustersExpandedAll = $state(false);
  let expandedClusterFingerprints = $state<string[]>([]);
  /** Root Finding ids whose current symptoms are expanded. */
  let expandedRootFindingIds = $state<string[]>([]);

  let findingStats = $state<FindingStats | null>(untrack(() => data.initialFindingStats ?? null));
  let findingStatsLoading = $state(false);
  let findingStatsError = $state<string | null>(untrack(() => data.initialFindingStatsError ?? null));

  // Guards server-backed filter results against out-of-order responses.
  let findingsRequestId = 0;
  let findingsEffectInitialized = false;
  // Same ordering guard for the diagnostic controls loaded per project.
  let diagnosticControlsRequestId = 0;

  const connectedHandoffProviders = $derived(
    handoffProviders.filter((provider) =>
      connectors.some((connector) => connector.kind === provider.kind && connector.enabled),
    ),
  );
  const connectedHandoffProviderKinds = $derived(
    new Set(connectedHandoffProviders.map((provider) => provider.kind)),
  );

  const selectedSeverities = $derived(facetState.severity ?? []);
  const selectedStages = $derived(facetState.stage ?? []);
  const selectedTrackers = $derived(facetState.tracker ?? []);

  const severityOptions = $derived<FilterOption[]>(
    ['critical', 'high', 'medium', 'low', 'info']
      .map((severity) => ({
        value: severity,
        label: severity.charAt(0).toUpperCase() + severity.slice(1),
        count: findingFilterCounts?.bySeverity[severity as FindingSeverity] ?? 0,
      }))
      .filter((option) => option.count > 0 || selectedSeverities.includes(option.value)),
  );

  const stageOptions = $derived<FilterOption[]>(
    (Object.entries(stageLabels) as Array<[FindingStage, string]>)
      .map(([value, label]) => ({
        value,
        label,
        count: findingFilterCounts?.byStage[value] ?? 0,
      }))
      .filter((option) => option.count > 0 || selectedStages.includes(option.value))
      .sort((a, b) => b.count - a.count),
  );

  const trackerOptions = $derived<FilterOption[]>(
    [
      ...handoffProviders.map((provider) => ({ value: provider.kind, label: provider.name })),
      { value: 'none', label: 'Not handed off' },
    ]
      .map((option) => ({
        ...option,
        count: findingFilterCounts?.byTracker[option.value as FindingTracker]?.total ?? 0,
      }))
      .filter((option) => option.count > 0 || selectedTrackers.includes(option.value)),
  );

  const filterFacets = $derived([
    { id: 'severity', title: 'Severity', options: severityOptions },
    { id: 'stage', title: 'Stage', options: stageOptions },
    { id: 'tracker', title: 'Tracker', options: trackerOptions },
  ]);

  const activeFilterCount = $derived(
    selectedSeverities.length + selectedStages.length + selectedTrackers.length,
  );
  const activeFilters = $derived(
    buildActiveFilterSummaries({
      query: '',
      dateRange,
      facetState,
      facets: filterFacets,
      includeDateRange: false,
    }),
  );
  const enabledDiagnosticRules = $derived(diagnosticRules.filter((rule) => rule.status === 'enabled'));
  const hasSearchOrFacetFilters = $derived(Boolean(searchText.trim()) || activeFilterCount > 0);

  // Causal grouping reorders findings so root causes lead and their symptoms
  // nest directly beneath them; independent findings follow. Cluster folding
  // then runs on that ordered list so the visual order follows the causal order.
  const causalGrouping = $derived(buildCausalGrouping(findings));
  const clusterGroups = $derived(buildFindingClusterGroups(causalGrouping.ordered));
  const expandedClusterFingerprintSet = $derived(new Set(expandedClusterFingerprints));
  const expandedRootFindingIdSet = $derived(new Set(expandedRootFindingIds));

  function isNestedSymptomCollapsed(finding: Finding): boolean {
    if (!isNestedSymptom(causalGrouping, finding)) return false;
    const rootFindingId = causalGrouping.rootIdBySymptomId.get(finding.id);
    return rootFindingId !== undefined && !expandedRootFindingIdSet.has(rootFindingId);
  }

  const findingRows = $derived<FindingRow[]>(
    clusterGroups.flatMap((group): FindingRow[] => {
      const expanded = clustersExpandedAll || expandedClusterFingerprintSet.has(group.fingerprint);
      if (group.findings.length === 1 || expanded) {
        return group.findings
          .filter((finding) => !isNestedSymptomCollapsed(finding))
          .map((finding) => ({ key: finding.id, kind: 'finding' as const, finding }));
      }
      return [{ key: `cluster:${group.fingerprint}`, kind: 'cluster' as const, cluster: group }];
    }),
  );

  const queueCards = $derived(
    findingFilterCounts ? buildFindingQueueCards(findingFilterCounts) : [],
  );
  const queueViews = $derived<PresetView[]>(
    queueCards.map((queue) => ({
      id: queue.id,
      label: queue.shortLabel,
      count: queue.count,
      icon: queueIcon(queue.id),
    })),
  );

  const selectedFindings = $derived(
    findings.filter((f) => selectedRowKeys.includes(f.id)),
  );

  const bulkActionAvailable = $derived(
    selectedFindings.some((f) => f.reviewStatus !== 'dismissed'),
  );

  // URL state sync (only after the initial read-from-URL pass, so a hard load
  // never calls replaceState before the SvelteKit router is ready).
  let urlHydrated = false;
  $effect(() => {
    // Read every reactive dependency before the hydration gate: an early
    // return on the first run would otherwise subscribe to nothing and the
    // effect would never run again, leaving the URL permanently out of sync.
    const params = new URLSearchParams(page.url.searchParams);
    const currentSearchText = searchText;
    const queue = selectedQueue;
    const range = dateRange;
    const severities = selectedSeverities;
    const stages = selectedStages;
    const trackers = selectedTrackers;
    const findingId = selectedFindingId;
    if (!urlHydrated) return;
    if (currentSearchText) params.set('search', currentSearchText); else params.delete('search');
    if (queue !== 'active') params.set('queue', queue); else params.delete('queue');
    if (range !== defaultTimeRange) params.set('range', range); else params.delete('range');
    if (severities.length) params.set('severity', severities.join(',')); else params.delete('severity');
    if (stages.length) params.set('stage', stages.join(',')); else params.delete('stage');
    if (trackers.length) params.set('tracker', trackers.join(',')); else params.delete('tracker');
    if (minConfidence !== null) params.set('minConfidence', String(minConfidence)); else params.delete('minConfidence');
    if (clustersExpandedAll) params.set('cluster', 'expanded');
    else if (expandedClusterFingerprints.length) params.set('cluster', expandedClusterFingerprints.join(','));
    else params.delete('cluster');
    params.delete('sort');
    if (findingId) params.set('finding', findingId); else params.delete('finding');
    const search = params.toString();
    const target = `${page.url.pathname}${search ? `?${search}` : ''}`;
    if (target !== page.url.pathname + page.url.search) {
      replaceState(target, {});
    }
  });

  // Initialize from URL
  $effect(() => {
    const params = new URLSearchParams(page.url.searchParams);
    const urlSearchText = params.get('search');
    const urlQueue = params.get('queue');
    const urlRange = params.get('range');
    const urlFinding = params.get('finding');
    if (urlSearchText !== null) searchText = urlSearchText;
    selectedQueue = normalizeFindingQueueView(urlQueue, 'active');
    dateRange = normalizeTimeRangeValue(urlRange, defaultTimeRange);
    facetState = {
      severity: (params.get('severity') ?? '').split(',').filter(Boolean),
      stage: (params.get('stage') ?? '').split(',').filter(Boolean),
      tracker: (params.get('tracker') ?? '').split(',').filter(Boolean),
    };
    minConfidence = parseMinConfidence(params.get('minConfidence'));
    const clusterParam = params.get('cluster');
    if (clusterParam === 'expanded') {
      clustersExpandedAll = true;
      expandedClusterFingerprints = [];
    } else if (clusterParam) {
      clustersExpandedAll = false;
      expandedClusterFingerprints = clusterParam.split(',').filter(Boolean);
    } else {
      clustersExpandedAll = false;
      expandedClusterFingerprints = [];
    }
    if (urlFinding) {
      selectedFindingId = urlFinding;
      if (
        selectedFinding?.id !== urlFinding &&
        !selectedFindingLoading &&
        !selectedFindingError
      ) {
        selectedFinding = null;
        void loadSelectedFinding(urlFinding);
      }
    }
    urlHydrated = true;
  });

  // Reload server-backed findings, counts, and chart data when filter state changes.
  $effect(() => {
    const range = dateRange;
    const queue = selectedQueue;
    const currentSearchText = searchText;
    const severities = selectedSeverities;
    const stages = selectedStages;
    const trackers = selectedTrackers;
    const currentMinConfidence = minConfidence;
    if (!findingsEffectInitialized) {
      findingsEffectInitialized = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void reloadFindings({ dateRange: range, queue, searchText: currentSearchText, severities, stages, trackers, minConfidence: currentMinConfidence });
    }, 250);
    return () => window.clearTimeout(timer);
  });

  $effect(() => {
    findings = [...data.findings];
    findingFilterCounts = data.initialFindingFilterCounts ?? null;
    findingFilterCountsError = data.initialFindingFilterCountsError ?? null;
    nextFindingsCursor = data.nextFindingsCursor;
    findingsError = data.findingsError;
    findingStats = data.initialFindingStats ?? null;
    findingStatsError = data.initialFindingStatsError ?? null;
    diagnosticRules = [...(data.initialDiagnosticRules ?? [])];
    diagnosticControlsError = data.initialDiagnosticControlsError ?? null;
    dateRange = data.initialDateRange ?? defaultTimeRange;
    selectedQueue = data.initialQueue ?? 'active';
    searchText = data.initialSearchText ?? '';
    minConfidence = data.initialMinConfidence ?? null;
    facetState = {
      severity: [...(data.initialSeverities ?? [])],
      stage: [...(data.initialStages ?? [])],
      tracker: [...(data.initialTrackers ?? [])],
    };
    findingsRequestId++;
  });

  $effect(() => {
    const projectId = data.projectId;
    if (diagnosticControlsProjectId === projectId) return;
    diagnosticControlsProjectId = projectId;
    void loadDiagnosticControls(projectId);
  });

  async function loadDiagnosticControls(projectId: string): Promise<void> {
    const requestId = ++diagnosticControlsRequestId;
    const client = apiClient.withProject(projectId);
    const [rulesResult, nextConnectors, chatModels, decisionModels] = await Promise.all([
      listDiagnosticRules(client).then(
        (rules) => ({ rules, failed: false as const }),
        () => ({ rules: [] as DiagnosticRule[], failed: true as const }),
      ),
      listProjectConnectors(apiClient.withProject(projectId)).catch(() => []),
      getGatewayModelSelectionManifest(client, {
        endpoint: 'chat-completions',
        features: ['json-mode'],
      }).catch(() => null),
      getGatewayModelSelectionManifest(client, { endpoint: 'decisions' }).catch(() => null),
    ]);
    // A newer project switch superseded this in-flight load; do not let its
    // late response overwrite the current project's controls.
    if (requestId !== diagnosticControlsRequestId || data.projectId !== projectId) return;
    diagnosticRules = rulesResult.rules;
    diagnosticControlsError = rulesResult.failed ? 'Diagnostic controls are unavailable.' : null;
    connectors = nextConnectors;
    // The reviewer accepts a text model (chat + json-mode) or a decision model.
    reviewModelOptions = mergeReviewModelOptions(
      chatModels?.options ?? [],
      decisionModels?.options ?? [],
    );
  }

  function handleDiagnosticRulesSaved(rules: DiagnosticRule[]): void {
    diagnosticRules = rules;
  }

  async function reloadConnectors(): Promise<void> {
    connectors = await listProjectConnectors(apiClient.withProject(data.projectId)).catch(() => []);
  }

  function openTrackerSetup(kind: IssueTrackerKind): void {
    setupTrackerKind = kind;
    trackerSetupOpen = true;
  }

  // OAuth returns from the API to the Findings page with `?tracker=&auth=`.
  $effect(() => {
    const authStatus = page.url.searchParams.get('auth');
    const authKind = page.url.searchParams.get('tracker');
    if (!authStatus || !authKind) return;
    const definition = getIssueTrackerDefinition(authKind);
    if (!definition) return;
    const signature = `${authKind}:${authStatus}`;
    if (signature === lastTrackerAuthSignature) return;
    lastTrackerAuthSignature = signature;
    void reloadConnectors();
    if (authStatus === 'connected') {
      toast.success(`${definition.name} connected`);
      openTrackerSetup(authKind as IssueTrackerKind);
    } else if (authStatus === 'unconfigured') {
      toast.error(`${definition.name} authorization is not configured`, {
        description: 'Set the provider OAuth client id and secret, or use a manual credential.',
      });
      openTrackerSetup(authKind as IssueTrackerKind);
    } else if (authStatus === 'unavailable') {
      toast.info(`${definition.name} authorization is not available yet`, {
        description: 'Manual credentials remain available.',
      });
      openTrackerSetup(authKind as IssueTrackerKind);
    } else if (authStatus === 'error') {
      toast.error(`${definition.name} authorization failed`);
      openTrackerSetup(authKind as IssueTrackerKind);
    }
    void goto(page.url.pathname, { replaceState: true, noScroll: true, keepFocus: true });
  });

  function buildFindingListParams(
    state: {
      dateRange: string;
      queue: FindingQueueView;
      searchText: string;
      severities: string[];
      stages: string[];
      trackers: string[];
      minConfidence: number | null;
    },
    cursor?: string | null,
  ) {
    const normalized = normalizeTimeRangeValue(state.dateRange, defaultTimeRange);
    const { startMs, endMs } = resolveTimeRange(normalized);
    return {
      limit: 50,
      ...(state.queue === 'all' ? {} : { queue: state.queue }),
      ...(state.searchText.trim() ? { searchText: state.searchText.trim() } : {}),
      ...(state.severities.length > 0 ? { severity: state.severities as FindingSeverity[] } : {}),
      ...(state.stages.length > 0 ? { stage: state.stages as FindingStage[] } : {}),
      ...(state.trackers.length > 0 ? { tracker: state.trackers as FindingTracker[] } : {}),
      ...(state.minConfidence !== null ? { minConfidence: state.minConfidence } : {}),
      lastSeenAfter: startMs,
      lastSeenBefore: endMs,
      ...(cursor ? { cursor } : {}),
    };
  }

  async function reloadFindings(state = currentFindingFilters()): Promise<void> {
    const requestId = ++findingsRequestId;
    findingsError = null;
    findingFilterCountsError = null;
    findingStatsError = null;
    findingStatsLoading = true;
    loadingMore = false;
    const listParams = buildFindingListParams(state);
    const { limit: _limit, ...countParams } = listParams;
    const [pageResult, countsResult, statsResult] = await Promise.allSettled([
      listFindings(apiClient.withProject(data.projectId), listParams),
      getFindingFilterCounts(apiClient.withProject(data.projectId), countParams),
      getFindingStats(apiClient.withProject(data.projectId), {
        ...listParams,
        range: normalizeTimeRangeValue(state.dateRange, defaultTimeRange),
      }),
    ]);
    if (requestId !== findingsRequestId) return;

    if (pageResult.status === 'fulfilled') {
      findings = pageResult.value.findings;
      nextFindingsCursor = pageResult.value.pagination.nextCursor;
      selectedRowKeys = [];
    } else {
      findingsError = pageResult.reason instanceof Error ? pageResult.reason.message : 'Failed to load findings.';
    }
    if (countsResult.status === 'fulfilled') findingFilterCounts = countsResult.value;
    else findingFilterCountsError = countsResult.reason instanceof Error ? countsResult.reason.message : 'Failed to load finding counts.';
    if (statsResult.status === 'fulfilled') findingStats = statsResult.value;
    else findingStatsError = statsResult.reason instanceof Error ? statsResult.reason.message : 'Failed to load finding statistics.';
    findingStatsLoading = false;
  }

  function currentFindingFilters() {
    return {
      dateRange,
      queue: selectedQueue,
      searchText,
      severities: selectedSeverities,
      stages: selectedStages,
      trackers: selectedTrackers,
      minConfidence,
    };
  }

  async function refreshFindings(options: { silent?: boolean } = {}): Promise<void> {
    if (refreshingFindings) return;
    refreshingFindings = true;
    try {
      await reloadFindings();
      if (!options.silent) toast.success('Findings refreshed');
    } catch (error) {
      if (!options.silent) {
        toast.error('Failed to refresh findings', {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    } finally {
      refreshingFindings = false;
    }
  }

  async function loadMoreFindings(): Promise<void> {
    const cursor = nextFindingsCursor;
    if (!cursor || loadingMore) return;
    loadingMore = true;
    const requestId = findingsRequestId;
    try {
      const pageResult = await listFindings(
        apiClient.withProject(data.projectId),
        buildFindingListParams(currentFindingFilters(), cursor),
      );
      if (requestId !== findingsRequestId) return;
      const known = new Set(findings.map((finding) => finding.id));
      findings = [...findings, ...pageResult.findings.filter((finding) => !known.has(finding.id))];
      nextFindingsCursor = pageResult.pagination.nextCursor;
    } catch (error) {
      if (requestId !== findingsRequestId) return;
      toast.error('Failed to load more findings', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      if (requestId === findingsRequestId) loadingMore = false;
    }
  }

  async function queueInitialScan(): Promise<void> {
    if (queuingInitialScan || enabledDiagnosticRules.length === 0) return;
    queuingInitialScan = true;
    const endMs = Date.now();
    const startMs = endMs - 24 * 60 * 60 * 1000;
    try {
      const results = await Promise.allSettled(
        enabledDiagnosticRules.map((rule) =>
          enqueueDiagnosticRuleBackfill(apiClient.withProject(data.projectId), rule.id, {
            startMs,
            endMs,
            maxConversations: 10_000,
          }),
        ),
      );
      const queued = results.filter((result) => result.status === 'fulfilled').length;
      const failed = results.length - queued;
      if (queued > 0) {
        toast.success('Historical scan queued', {
          description: `Scanning the last 24 hours with ${queued} enabled rule${queued === 1 ? '' : 's'}.`,
        });
      }
      if (failed > 0) toast.error(`${failed} diagnostic rule${failed === 1 ? '' : 's'} could not be queued.`);
    } finally {
      queuingInitialScan = false;
    }
  }

  function workItemStatusLabel(finding: Finding): string {
    const workItem = finding.workItem;
    if (finding.handoff?.status === 'pending') return 'Creating';
    if (finding.handoff?.status === 'failed') return 'Creation failed';
    if (!workItem) return '';
    if (workItem.status === 'doing') return 'In progress';
    if (workItem.status === 'done') return 'Done';
    if (workItem.status === 'canceled') return 'Canceled';
    if (workItem.status === 'todo') return 'Planned';
    return 'Unknown';
  }

  function selectQueue(queue: FindingQueueView): void {
    selectedQueue = queue;
  }

  function setFindingPreviewOpen(key: string, open: boolean): void {
    if (open) {
      // The detail drawer carries the same summary and actions. Once a finding
      // is open, hovering another row must not stack a second preview on it.
      if (selectedFindingId) return;
      activeFindingPreviewKey = key;
      return;
    }
    if (activeFindingPreviewKey === key) activeFindingPreviewKey = null;
  }

  function openConversationById(
    conversationId: string,
    traceId: string | null,
    startedAt: number | null,
  ): void {
    openedConversationTrace = conversationTraceStub(
      conversationId,
      traceId,
      startedAt ?? Date.now(),
    );
  }

  function openLatestConversation(finding: Finding): void {
    const occurrence = getLatestFindingConversationOccurrence(finding.conversationOccurrences);
    if (!occurrence) return;
    openConversationById(
      occurrence.conversationId,
      occurrence.latestTraceId,
      getFindingOccurrenceLastDetectedAt(occurrence),
    );
  }

  function queueIcon(queue: FindingQueueView): IconComponent {
    switch (queue) {
      case 'active': return CircleAlert;
      case 'resolved': return CheckCircle2;
      case 'ignored': return CircleSlash;
      case 'all':
      default: return Activity;
    }
  }

  /** Narrow the table to one tracker and reveal the facet that now holds the filter. */
  function selectTracker(provider: FindingWorkItemProvider): void {
    facetState = { ...facetState, tracker: [provider] };
    showFilters = true;
  }

  function clearAllFilters(): void {
    facetState = {};
    searchText = '';
    minConfidence = null;
  }

  function removeActiveFilter(filter: ActiveFilterSummary): void {
    facetState = removeActiveFilterFromState(filter, facetState);
  }

  const consoleState = $derived<ConsoleViewState>(
    findingsError && findings.length === 0 ? 'empty' : findingRows.length === 0 ? 'empty' : 'data',
  );

  async function loadSelectedFinding(findingId: string): Promise<void> {
    const requestedId = findingId;
    selectedFindingLoading = true;
    selectedFindingError = null;
    try {
      const detail = await getFinding(apiClient.withProject(data.projectId), requestedId);
      if (selectedFindingId === requestedId) selectedFinding = detail;
    } catch (error) {
      if (selectedFindingId === requestedId) {
        selectedFinding = null;
        selectedFindingError = error instanceof Error ? error.message : 'Failed to load finding details.';
      }
    } finally {
      if (selectedFindingId === requestedId) selectedFindingLoading = false;
    }
  }

  function handleRowClick(row: FindingRow): void {
    if (row.kind === 'cluster') {
      toggleClusterExpanded(row.cluster.fingerprint);
      return;
    }
    activeFindingPreviewKey = null;
    if (selectedFindingId === row.key) {
      selectedFindingId = null;
      selectedFinding = null;
      selectedFindingError = null;
      return;
    }
    selectedFindingId = row.key;
    selectedFinding = null;
    selectedFindingError = null;
    void loadSelectedFinding(row.key);
  }

  function toggleClusterExpanded(fingerprint: string): void {
    if (clustersExpandedAll) {
      clustersExpandedAll = false;
      expandedClusterFingerprints = [];
      return;
    }
    expandedClusterFingerprints = expandedClusterFingerprintSet.has(fingerprint)
      ? expandedClusterFingerprints.filter((fp) => fp !== fingerprint)
      : [...expandedClusterFingerprints, fingerprint];
  }

  function toggleRootSymptoms(findingId: string): void {
    expandedRootFindingIds = expandedRootFindingIdSet.has(findingId)
      ? expandedRootFindingIds.filter((id) => id !== findingId)
      : [...expandedRootFindingIds, findingId];
  }

  async function openCausalFinding(findingId: string): Promise<void> {
    activeFindingPreviewKey = null;
    const loaded = findings.find((finding) => finding.id === findingId);
    if (loaded) {
      selectedFindingId = loaded.id;
      selectedFinding = null;
      selectedFindingError = null;
      void loadSelectedFinding(loaded.id);
      return;
    }
    await goto(workspaceProjectRoutes.finding(data.projectSlug, findingId));
  }

  function handleToggleRowSelection(row: FindingRow, selected: boolean): void {
    const keys = row.kind === 'cluster' ? row.cluster.findings.map((f) => f.id) : [row.key];
    const next = new Set(selectedRowKeys);
    for (const key of keys) {
      if (selected) next.add(key); else next.delete(key);
    }
    selectedRowKeys = [...next];
  }

  function handleToggleAllRowsSelection(selected: boolean): void {
    if (!selected) {
      selectedRowKeys = [];
      return;
    }
    const keys = new Set(selectedRowKeys);
    for (const row of findingRows) {
      if (row.kind === 'cluster') {
        for (const finding of row.cluster.findings) keys.add(finding.id);
      } else {
        keys.add(row.key);
      }
    }
    selectedRowKeys = [...keys];
  }

  function clearSelection(): void {
    selectedRowKeys = [];
  }

  let mutatingFindingId = $state<string | null>(null);

  async function applyFindingUpdate(updated: FindingDetail): Promise<void> {
    selectedFinding = updated;
    await reloadFindings();
  }

  async function mutateFinding(
    finding: Finding | FindingDetail,
    operation: () => Promise<FindingDetail>,
    successMessage: string,
  ): Promise<void> {
    if (mutatingFindingId) return;
    mutatingFindingId = finding.id;
    try {
      const updated = await operation();
      await applyFindingUpdate(updated);
      toast.success(successMessage);
    } catch (error) {
      toast.error('Failed to update finding', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      mutatingFindingId = null;
    }
  }

  async function confirmFinding(finding: Finding): Promise<void> {
    await mutateFinding(
      finding,
      () => updateFinding(apiClient.withProject(data.projectId), finding.id, { reviewStatus: 'confirmed' }),
      'Finding confirmed as a real issue.',
    );
  }

  function requestDismissal(targets: Finding[]): void {
    pendingDismissFindings = targets.filter((finding) => finding.reviewStatus !== 'dismissed');
    dismissDialogOpen = pendingDismissFindings.length > 0;
  }

  async function dismissFindings(
    targets: Finding[],
    dismissalReason: FindingDismissalReason,
  ): Promise<void> {
    const results = await Promise.allSettled(
      targets.map((finding) =>
        updateFinding(apiClient.withProject(data.projectId), finding.id, {
          reviewStatus: 'dismissed',
          dismissalReason,
        }),
      ),
    );
    const updated = results
      .filter(
        (result): result is PromiseFulfilledResult<FindingDetail> => result.status === 'fulfilled',
      )
      .map((result) => result.value);
    const failed = results.length - updated.length;
    toast.success(
      `${updated.length} Finding${updated.length === 1 ? '' : 's'} ignored.${failed > 0 ? ` ${failed} failed.` : ''}`,
    );
    pendingDismissFindings = [];
    clearSelection();
    await reloadFindings();
  }

  async function bulkConfirmFindings(): Promise<void> {
    const targets = selectedFindings.filter((finding) => finding.reviewStatus !== 'confirmed');
    if (targets.length === 0) return;
    const results = await Promise.allSettled(
      targets.map((finding) =>
        updateFinding(apiClient.withProject(data.projectId), finding.id, { reviewStatus: 'confirmed' }),
      ),
    );
    const updated = results
      .filter((r): r is PromiseFulfilledResult<FindingDetail> => r.status === 'fulfilled')
      .map((r) => r.value);
    const updatedIds = new Set(updated.map((f) => f.id));
    if (selectedFinding && updatedIds.has(selectedFinding.id)) {
      selectedFinding = updated.find((finding) => finding.id === selectedFinding!.id) ?? selectedFinding;
    }
    const failed = results.filter((r) => r.status === 'rejected').length;
    toast.success(
      `${updated.length} Finding${updated.length === 1 ? '' : 's'} confirmed as real issues.${failed > 0 ? ` ${failed} failed.` : ''}`,
    );
    clearSelection();
    await reloadFindings();
  }

  async function setResolutionStatus(finding: Finding, resolutionStatus: 'resolved' | 'unresolved'): Promise<void> {
    try {
      const updated = await updateFinding(apiClient.withProject(data.projectId), finding.id, { resolutionStatus });
      await applyFindingUpdate(updated);
      toast.success(resolutionStatus === 'resolved' ? 'Fix verified.' : 'Finding reopened for action.');
    } catch (error) {
      toast.error('Failed to update resolution', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function handoffForRepair(finding: Finding, provider: FindingWorkItemProvider): Promise<void> {
    try {
      const updated = await startFindingHandoff(apiClient.withProject(data.projectId), finding.id, { provider });
      await applyFindingUpdate(updated);
      toast.success(`Repair task created in ${providerName(provider)}.`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast.info('A work item already exists');
        await refreshFindings({ silent: true });
      } else if (error instanceof ApiError && error.code === 'WORK_ITEM_PROVIDER_UNAVAILABLE') {
        toast.error(`${providerName(provider)} is unavailable`, {
          description: 'Reconnect the provider and verify its default destination.',
        });
      } else if (error instanceof ApiError && error.status === 503) {
        toast.error('Work item creation unavailable', {
          description: error.serverMessage ?? 'This deployment cannot create work items right now.',
        });
      } else {
        toast.error('Failed to create work item', {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    }
  }

  async function retryWorkItem(finding: Finding): Promise<void> {
    if (!finding.handoff) return;
    try {
      const updated = await retryFindingHandoff(apiClient.withProject(data.projectId), finding.id, finding.handoff.id);
      await applyFindingUpdate(updated);
      toast.success('Work item creation retried');
    } catch (error) {
      toast.error('Failed to retry work item', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function replaceWorkItem(finding: Finding, provider: FindingWorkItemProvider): Promise<void> {
    if (!finding.workItem) return;
    try {
      const updated = await replaceFindingWorkItem(apiClient.withProject(data.projectId), finding.id, finding.workItem.id, { provider });
      await applyFindingUpdate(updated);
      toast.success(`Replacement created in ${providerName(provider)}`);
    } catch (error) {
      toast.error('Failed to replace work item', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function abandonWorkItem(finding: Finding): Promise<void> {
    if (!finding.handoff) return;
    try {
      const updated = await abandonFindingHandoff(apiClient.withProject(data.projectId), finding.id, finding.handoff.id);
      await applyFindingUpdate(updated);
      toast.success('Work item handoff abandoned');
    } catch (error) {
      toast.error('Failed to abandon work item', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function syncWorkItem(finding: Finding): Promise<void> {
    if (!finding.workItem) return;
    try {
      const result = await syncFindingWorkItem(apiClient.withProject(data.projectId), finding.id, finding.workItem.id);
      const updated = result.finding;
      await applyFindingUpdate(updated);
      if (result.outcome === 'failed') {
        toast.error('Work item sync failed', { description: updated.workItem?.lastError ?? undefined });
      } else if (result.outcome === 'not_current' || result.outcome === 'not_syncable') {
        toast.info('Work item is not syncable');
      } else {
        toast.success(result.outcome === 'updated' ? 'Work item status updated' : 'Work item is up to date');
      }
    } catch (error) {
      toast.error('Failed to sync work item', {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }

  function formatRelativeTime(timestamp: number): string {
    const deltaSeconds = Math.round((timestamp - Date.now()) / 1_000);
    const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    const ranges = [
      { unit: 'year', seconds: 31_536_000 },
      { unit: 'month', seconds: 2_592_000 },
      { unit: 'week', seconds: 604_800 },
      { unit: 'day', seconds: 86_400 },
      { unit: 'hour', seconds: 3_600 },
      { unit: 'minute', seconds: 60 },
    ] as const;
    for (const range of ranges) {
      if (Math.abs(deltaSeconds) >= range.seconds) {
        return formatter.format(Math.round(deltaSeconds / range.seconds), range.unit);
      }
    }
    return formatter.format(deltaSeconds, 'second');
  }

  function providerName(provider: FindingWorkItemProvider): string {
    return handoffProviderName(handoffProviders, provider);
  }

</script>

<svelte:head>
  <title>Findings · Provon</title>
</svelte:head>

{#snippet issueTrackers()}
  <IssueTrackerPopover
    projectId={data.projectId}
    providers={handoffProviders}
    {connectors}
    trackerCounts={findingFilterCounts?.byTracker ?? null}
    {selectedTrackers}
    onSelectTracker={selectTracker}
    onConfigureTracker={openTrackerSetup}
    onConfigureWebhook={(endpoint) => {
      webhookFormEndpoint = endpoint;
      webhookFormOpen = true;
    }}
  />
{/snippet}

<div class="flex h-full min-h-0 w-full flex-col gap-6 overflow-hidden">
  <!-- Header / Toolbar -->
  <PageToolbar
    bind:searchValue={searchText}
    searchPlaceholder="Search findings..."
    searchAriaLabel="Search findings"
    initialSearchOpen={Boolean(data.initialSearchText)}
    bind:filtersOpen={showFilters}
    {activeFilterCount}
    showActionsSeparator={false}
    {columns}
    bind:visibleColumnIds
    bind:columnOrderIds
    onRefresh={() => void refreshFindings()}
    refreshing={refreshingFindings}
    refreshAriaLabel="Refresh findings"
    refreshLabel="Refresh findings"
  >
    {#snippet actionsStart()}
      <TimeRangeSelect
        bind:value={dateRange}
        options={consoleTimeRangePresets}
        remember={{ projectId: data.projectId, view: 'analysis', urlHasExplicitRange }}
        align="start"
      />
    {/snippet}

    {#snippet leading()}
      <ToolbarScrollTrack>
        <PresetViewTabs
          views={queueViews}
          selectedId={selectedQueue}
          onSelect={(id) => selectQueue(id as FindingQueueView)}
        />
      </ToolbarScrollTrack>
    {/snippet}

    {#snippet actions()}
      <DiagnosticRulesDrawer
        initialRules={diagnosticRules}
        modelOptions={reviewModelOptions}
        onSavedRules={handleDiagnosticRulesSaved}
      />
      {@render issueTrackers()}
      <VolumeVisibilityToggle bind:show={showFindingVolume} label="finding volume" />
    {/snippet}

    {#snippet narrowActions()}
      <DiagnosticRulesDrawer
        initialRules={diagnosticRules}
        modelOptions={reviewModelOptions}
        onSavedRules={handleDiagnosticRulesSaved}
      />
      {@render issueTrackers()}
    {/snippet}

    {#snippet menuItems()}
      <VolumeVisibilityMenuItem bind:show={showFindingVolume} label="finding volume" />
    {/snippet}
  </PageToolbar>

  {#if showFindingVolume}
    <div class="shrink-0">
      <FindingStatsChart
        stats={findingStats}
        loading={findingStatsLoading}
        error={findingStatsError}
      />
    </div>
  {/if}

  <!-- Table console: ConsoleLayout owns the frame/empty-state invariant -->
  <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <ConsoleLayout
      state={consoleState}
      hasSidebar={showFilters}
      bind:sidebarOpen={showFilters}
      sidebarEntityLabel="findings"
    >
      {#snippet sidebar()}
        <FacetedFilterSidebar
          facets={filterFacets}
          bind:state={facetState}
          hasActiveFilters={activeFilterCount > 0}
          {activeFilters}
          onRemoveFilter={removeActiveFilter}
          resetFilters={clearAllFilters}
        />
      {/snippet}

      {#snippet empty()}
        {#if findingsError && findings.length === 0}
          <EmptyState variant="error" title="Findings are unavailable" description={findingsError} />
        {:else if diagnosticControlsError}
          <EmptyState
            variant="error"
            title="Diagnostic controls are unavailable"
            description={diagnosticControlsError}
          />
        {:else if enabledDiagnosticRules.length === 0}
          <EmptyState
            illustration="findings"
            title="No diagnostic rules are enabled"
            description="Open Rules in the toolbar and enable at least one rule. Automatic diagnosis runs while any rule is on."
          />
        {:else if hasSearchOrFacetFilters}
          <EmptyState
            illustration="search"
            title="No findings match these filters"
            description="Clear the search or filters to return to the active queue."
          >
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={clearAllFilters}>Clear filters</Button>
            {/snippet}
          </EmptyState>
        {:else if selectedQueue !== 'all' && (findingFilterCounts?.byQueue.all ?? 0) > 0}
          <EmptyState
            illustration="findings"
            title={`No ${selectedQueue} findings in this time range`}
            description="Choose another queue or widen the selected time range."
          />
        {:else}
          <EmptyState
            illustration="findings"
            title="No findings yet"
            description="No conversation in this time range produced a finding. Scan recent history now or wait for new conversations."
          >
            {#snippet actions()}
              <Button
                variant="outline"
                size="sm"
                disabled={queuingInitialScan}
                onclick={() => void queueInitialScan()}
              >
                {#if queuingInitialScan}<LoaderCircle class="size-3.5 animate-spin" />{/if}
                Scan last 24 hours
              </Button>
            {/snippet}
          </EmptyState>
        {/if}
      {/snippet}

      <EntityDataTable
          rows={findingRows}
          {columns}
          iconOf={columnIcon}
          bind:visibleColumnIds
          bind:columnOrderIds
          selectedRowKey={selectedFindingId}
          selectedRowKeys={selectedRowKeys}
          entityLabel="findings"
          tablePreferencesKey="project.findings.console.v7"
          showToolbar={false}
          heightMode="fill"
          showFilterToggle={false}
          showColumnsMenu={false}
          showRowHeightMenu={false}
          showSearch={false}
          showDateRange={false}
          showAutoRefresh={false}
          onRowClick={handleRowClick}
          onToggleRowSelection={handleToggleRowSelection}
          onToggleAllRowsSelection={handleToggleAllRowsSelection}
        >
          {#snippet footerActions()}
            {#if nextFindingsCursor}
              <Button variant="outline" size="sm" disabled={loadingMore} onclick={() => void loadMoreFindings()}>
                {#if loadingMore}<LoaderCircle class="size-3 animate-spin" />{/if}
                {loadingMore ? 'Loading...' : 'Load more'}
              </Button>
            {/if}
          {/snippet}

          {#snippet indexContent(row: FindingRow)}
            {#if row.kind === 'cluster'}
              <span class="inline-flex size-5 shrink-0 cursor-default items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Layers class="size-3.5" />
              </span>
            {:else}
              {@const finding = row.finding}
            {@const visual = findingStatusVisual(finding)}
            <span class="flex items-center gap-1.5">
              {#if finding.observationRole === 'root'}
                <span class="h-4 w-0.5 rounded-full bg-warning" aria-hidden="true"></span>
              {/if}
            <Tooltip.Provider delayDuration={200}>
              <Tooltip.Root>
                <Tooltip.Trigger>
                  {#snippet child({ props })}
                    <span
                      {...props}
                      class="inline-flex size-5 shrink-0 cursor-default items-center justify-center rounded-full {visual.containerClass}"
                    >
                      <visual.icon class="size-3.5" />
                    </span>
                  {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="right" class="text-caption">
                  {visual.label}{visual.detail ? ` · ${visual.detail}` : ''}
                </Tooltip.Content>
              </Tooltip.Root>
            </Tooltip.Provider>
            </span>
            {/if}
          {/snippet}

          {#snippet cellContent(row: FindingRow, columnId: string)}
            {#if row.kind === 'cluster'}
              {@const group = row.cluster}
              {#if columnId === 'title'}
                {@const clusterRoot = group.findings[0]}
                {@const clusterRootBadge = clusterRoot ? findingObservationRoleBadge(clusterRoot.observationRole) : null}
                <div class="flex min-w-0 flex-col gap-1">
                  <div class="flex min-w-0 items-center gap-1.5">
                    {#if clustersExpandedAll}
                      <ChevronDown class="size-3.5 shrink-0 text-muted-foreground" />
                    {:else}
                      <ChevronRight class="size-3.5 shrink-0 text-muted-foreground" />
                    {/if}
                    <span class="min-w-0 truncate text-label font-medium text-foreground">
                      {group.title}
                    </span>
                    <Badge variant="secondary" class="h-4 shrink-0 px-1.5 text-micro tabular-nums">
                      ×{group.findings.length}
                    </Badge>
                    {#if clusterRootBadge}
                      <Badge variant={clusterRootBadge.variant} class="h-4 shrink-0 px-1.5 text-micro">
                        {clusterRootBadge.label}
                      </Badge>
                    {/if}
                    {#if clusterRoot && nestedSymptomCount(causalGrouping, clusterRoot) > 0}
                      <button
                        type="button"
                        class="inline-flex h-4 shrink-0 items-center gap-0.5 rounded px-1 text-micro tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={expandedRootFindingIdSet.has(clusterRoot.id)
                          ? 'Hide nested symptoms'
                          : 'Show nested symptoms'}
                        onclick={(event) => {
                          event.stopPropagation();
                          toggleRootSymptoms(clusterRoot.id);
                        }}
                        onkeydown={(event) => event.stopPropagation()}
                      >
                        {#if expandedRootFindingIdSet.has(clusterRoot.id)}
                          <ChevronDown class="size-3" />
                        {:else}
                          <ChevronRight class="size-3" />
                        {/if}
                        {nestedSymptomCount(causalGrouping, clusterRoot)}
                      </button>
                    {/if}
                  </div>
                  <span class="truncate text-caption text-muted-foreground">
                    Confidence {formatConfidence(group.minConfidence)}–{formatConfidence(group.maxConfidence)}
                  </span>
                </div>
              {:else if columnId === 'severity'}
                <Badge variant={findingSeverityBadgeVariant(group.severity)} class="h-5 px-2 text-caption font-medium">
                  {findingSeverityLabel(group.severity)}
                </Badge>
              {:else if columnId === 'category'}
                {@const first = group.findings[0]}
                {@const CategoryIcon = first ? iconForFinding(first) : null}
                <span class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 text-label text-muted-foreground">
                  {#if CategoryIcon}<CategoryIcon class="size-3.5 shrink-0 opacity-70" />{/if}
                  <span class="min-w-0 truncate">{first ? findingTypeLabel(first) : ''}</span>
                </span>
              {:else if columnId === 'impact'}
                <span class="inline-flex max-w-full items-center gap-1 tabular-nums text-label font-medium text-foreground">
                  <MessageSquare class="size-3 shrink-0 opacity-60" />
                  <span class="min-w-0 truncate">{group.impact}</span>
                </span>
              {:else if columnId === 'lastSeenAt' || columnId === 'firstSeenAt' || columnId === 'createdAt'}
                {@const timeValue =
                  columnId === 'lastSeenAt'
                    ? group.lastSeenAt
                    : group.firstSeenAt}
                <span class="inline-flex w-full min-w-0 max-w-full items-center gap-1 text-label text-muted-foreground">
                  <Clock class="size-3 shrink-0 opacity-70" />
                  <span class="min-w-0 truncate">{formatRelativeTime(timeValue)}</span>
                </span>
              {:else}
                <span class="text-caption text-muted-foreground">—</span>
              {/if}
            {:else}
              {@const finding = row.finding}
              {#if columnId === 'title'}
              {@const previewKey = row.key}
              {@const nested = isNestedSymptom(causalGrouping, finding)}
              {@const symptomCount = finding.observationRole === 'root' ? nestedSymptomCount(causalGrouping, finding) : 0}
              {@const rootExpanded = finding.observationRole === 'root' && expandedRootFindingIdSet.has(finding.id)}
              {@const roleBadge = findingObservationRoleBadge(finding.observationRole)}
              <div class="flex min-w-0 items-center gap-1.5">
                {#if symptomCount > 0}
                  <button
                    type="button"
                    class="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={rootExpanded ? 'Hide nested symptoms' : 'Show nested symptoms'}
                    onclick={(event) => {
                      event.stopPropagation();
                      toggleRootSymptoms(finding.id);
                    }}
                    onkeydown={(event) => event.stopPropagation()}
                  >
                    {#if rootExpanded}
                      <ChevronDown class="size-3.5" />
                    {:else}
                      <ChevronRight class="size-3.5" />
                    {/if}
                  </button>
                {:else if nested}
                  <span class="size-5 shrink-0" aria-hidden="true"></span>
                {/if}
              <HoverCard.Root
                open={activeFindingPreviewKey === previewKey}
                onOpenChange={(open) => setFindingPreviewOpen(previewKey, open)}
                openDelay={150}
                closeDelay={200}
              >
                <HoverCard.Trigger class="block min-w-0">
                  <div class="flex min-w-0 items-center gap-2">
                    <span class="min-w-0 truncate {nested
                      ? 'text-caption text-muted-foreground'
                      : 'text-label font-medium text-foreground'}">
                      {finding.title || 'Untitled finding'}
                    </span>
                    {#if roleBadge}
                      <Badge
                        variant={roleBadge.variant}
                        class="h-4 shrink-0 px-1.5 text-micro {nested ? '' : 'font-normal'}"
                      >
                        {roleBadge.label}
                      </Badge>
                    {/if}
                    {#if symptomCount > 0 && !rootExpanded}
                      <span class="shrink-0 text-micro tabular-nums text-muted-foreground">
                        +{symptomCount}
                      </span>
                    {/if}
                  </div>
                </HoverCard.Trigger>
                <HoverCard.Content
                  align="start"
                  interactOutsideBehavior="defer-otherwise-close"
                  class="w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-border p-0 shadow-2xl"
                >
                  <FindingHoverPreview
                    {finding}
                    connectedProviderKinds={connectedHandoffProviderKinds}
                    busy={mutatingFindingId === finding.id}
                    onConfirm={(f) => void confirmFinding(f)}
                    onDismiss={(f) => requestDismissal([f])}
                    onResolve={(f) => void setResolutionStatus(f, 'resolved')}
                    onReopen={(f) => void setResolutionStatus(f, 'unresolved')}
                    onActionPerformed={() => setFindingPreviewOpen(previewKey, false)}
                  />
                </HoverCard.Content>
              </HoverCard.Root>
              </div>
            {:else if columnId === 'category'}
              {@const CategoryIcon = iconForFinding(finding)}
              <span class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 text-label text-muted-foreground">
                <CategoryIcon class="size-3.5 shrink-0 opacity-70" />
                <span class="min-w-0 truncate">{findingTypeLabel(finding)}</span>
              </span>
            {:else if columnId === 'severity'}
              <Badge variant={findingSeverityBadgeVariant(finding.severity)} class="h-5 px-2 text-caption font-medium">
                {findingSeverityLabel(finding.severity)}
              </Badge>
            {:else if columnId === 'impact'}
              {@const impact = findingImpactCount(finding)}
              <Tooltip.Provider delayDuration={200}>
                <Tooltip.Root>
                  <Tooltip.Trigger>
                    {#snippet child({ props })}
                      <span {...props} class="inline-flex max-w-full items-center gap-1 tabular-nums text-label font-medium text-foreground">
                        <MessageSquare class="size-3 shrink-0 opacity-60" />
                        <span class="min-w-0 truncate">{impact}</span>
                      </span>
                    {/snippet}
                  </Tooltip.Trigger>
                  <Tooltip.Content side="top" class="max-w-56 text-caption">
                    {impact} conversation{impact === 1 ? '' : 's'} affected
                  </Tooltip.Content>
                </Tooltip.Root>
              </Tooltip.Provider>
            {:else if columnId === 'trend'}
              {@const range = resolveTimeRange(normalizeTimeRangeValue(dateRange, defaultTimeRange))}
              <FindingOccurrenceSparkline
                occurrences={finding.conversationOccurrences}
                startMs={range.startMs}
                endMs={range.endMs}
              />
            {:else if columnId === 'status'}
              {@const statusVisual = findingStatusVisual(finding)}
              <Tooltip.Provider delayDuration={200}>
                <Tooltip.Root>
                  <Tooltip.Trigger>
                    {#snippet child({ props })}
                      <span {...props} class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 text-label font-medium text-foreground">
                        <span class="inline-flex size-5 shrink-0 items-center justify-center rounded-full {statusVisual.containerClass}">
                          <statusVisual.icon class="size-3" />
                        </span>
                        <span class="min-w-0 truncate">{statusVisual.label}</span>
                        {#if statusVisual.hasAlert}
                          <CircleAlert class="size-3.5 shrink-0 text-destructive" />
                        {/if}
                      </span>
                    {/snippet}
                  </Tooltip.Trigger>
                  <Tooltip.Content side="top" class="text-caption">
                    {statusVisual.label}{statusVisual.detail ? ` · ${statusVisual.detail}` : ''}
                  </Tooltip.Content>
                </Tooltip.Root>
              </Tooltip.Provider>
            {:else if columnId === 'issue'}
              {#if finding.workItem}
                {@const workItem = finding.workItem}
                {@const provider = handoffProviders.find((p) => p.kind === workItem.provider)}
                {@const issueKey = workItem.externalKey ?? workItem.externalId ?? workItem.id}
                <Tooltip.Provider delayDuration={200}>
                  <Tooltip.Root>
                    <Tooltip.Trigger>
                      {#snippet child({ props })}
                        {#if workItem.url}
                          <a
                            {...props}
                            href={workItem.url}
                            target="_blank"
                            rel="noreferrer"
                            class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 rounded text-label text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onclick={(event) => event.stopPropagation()}
                            onkeydown={(event) => event.stopPropagation()}
                            aria-label={`Open ${providerName(workItem.provider)} issue ${issueKey}`}
                          >
                            {#if provider}
                              <img class="size-3.5 shrink-0" src={provider.icon} alt="" aria-hidden="true" />
                            {:else}
                              <ExternalLink class="size-3.5 shrink-0" />
                            {/if}
                            <span class="min-w-0 truncate font-mono">{issueKey}</span>
                            <ExternalLink class="size-3 shrink-0 opacity-70" />
                          </a>
                        {:else}
                          <span {...props} class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 text-label text-muted-foreground">
                            {#if provider}
                              <img class="size-3.5 shrink-0" src={provider.icon} alt="" aria-hidden="true" />
                            {:else}
                              <Send class="size-3.5 shrink-0" />
                            {/if}
                            <span class="min-w-0 truncate font-mono">{issueKey}</span>
                          </span>
                        {/if}
                      {/snippet}
                    </Tooltip.Trigger>
                    <Tooltip.Content side="top" class="text-caption">
                      {providerName(workItem.provider)} · {workItemStatusLabel(finding)}
                      {workItem.url ? ' · Open issue' : ''}
                    </Tooltip.Content>
                  </Tooltip.Root>
                </Tooltip.Provider>
              {:else}
                <span class="text-caption text-muted-foreground">—</span>
              {/if}
            {:else if columnId === 'conversation'}
              {@const latestConversation = getLatestFindingConversationOccurrence(
                finding.conversationOccurrences,
              )}
              {#if latestConversation}
                <button
                  type="button"
                  class="inline-flex w-full min-w-0 max-w-full items-center gap-1.5 rounded text-label text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title="Open conversation detail"
                  aria-label={`Open conversation ${latestConversation.conversationId}`}
                  onclick={(event) => {
                    event.stopPropagation();
                    openLatestConversation(finding);
                  }}
                  onkeydown={(event) => event.stopPropagation()}
                >
                  <code class="min-w-0 truncate font-mono" title={latestConversation.conversationId}>
                    {latestConversation.conversationId}
                  </code>
                  <MessageSquare class="size-3 shrink-0" />
                </button>
              {:else}
                <span class="text-caption text-muted-foreground">—</span>
              {/if}
            {:else if columnId === 'lastSeenAt' || columnId === 'firstSeenAt' || columnId === 'createdAt'}
              {@const timeCell =
                columnId === 'lastSeenAt'
                  ? { value: finding.lastSeenAt, icon: Clock, label: 'Last seen' }
                  : columnId === 'firstSeenAt'
                    ? { value: finding.firstSeenAt, icon: History, label: 'First seen' }
                    : { value: finding.createdAt, icon: CalendarPlus, label: 'Created' }}
              {@const TimeIcon = timeCell.icon}
              <Tooltip.Provider delayDuration={200}>
                <Tooltip.Root>
                  <Tooltip.Trigger>
                    {#snippet child({ props })}
                      <span {...props} class="inline-flex w-full min-w-0 max-w-full items-center gap-1 text-label text-muted-foreground">
                        <TimeIcon class="size-3 shrink-0 opacity-70" />
                        <span class="min-w-0 truncate">{formatRelativeTime(timeCell.value)}</span>
                      </span>
                    {/snippet}
                  </Tooltip.Trigger>
                  <Tooltip.Content side="top" class="text-caption">
                    {timeCell.label} · {formatDate(timeCell.value)}
                  </Tooltip.Content>
                </Tooltip.Root>
              </Tooltip.Provider>
              {/if}
            {/if}
          {/snippet}
        </EntityDataTable>
    </ConsoleLayout>

    <!-- Floating bulk-action toolbar -->
      {#if selectedRowKeys.length > 0}
        <div
          transition:fly={{ y: 16, duration: 180 }}
          role="toolbar"
          aria-label="Bulk actions"
          class="absolute bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          <span class="flex items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 text-label font-semibold tabular-nums">
            <Check class="size-3.5 text-primary" />
            {selectedRowKeys.length} selected
          </span>
          <span class="mx-1 h-4 w-px bg-border"></span>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 rounded-lg text-label"
            disabled={!bulkActionAvailable}
            onclick={() => void bulkConfirmFindings()}
          >
            <Check class="size-3.5 text-success" /> Confirm issues
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 rounded-lg text-label"
            disabled={!bulkActionAvailable}
            onclick={() => requestDismissal(selectedFindings)}
          >
            <X class="size-3.5 text-muted-foreground" /> Ignore
          </Button>
          <span class="mx-1 h-4 w-px bg-border"></span>
          <button
            type="button"
            class="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onclick={clearSelection}
            aria-label="Clear selection"
          >
            <X class="size-3.5" />
          </button>
        </div>
      {/if}
  </div>
</div>

<!-- Finding detail drawer -->
{#if selectedFindingId}
  {#if selectedFinding}
    <FindingDrawer
      finding={selectedFinding}
      projectSlug={data.projectSlug}
      handoffProviders={handoffProviders}
      connectedProviderKinds={connectedHandoffProviderKinds}
      mutatingId={mutatingFindingId}
      onClose={() => {
        selectedFindingId = null;
        selectedFinding = null;
        selectedFindingError = null;
      }}
      onConfirm={(f) => void confirmFinding(f)}
      onDismiss={(f) => requestDismissal([f])}
      onResolve={(f) => void setResolutionStatus(f, 'resolved')}
      onReopen={(f) => void setResolutionStatus(f, 'unresolved')}
      onHandoff={(f, provider) => void handoffForRepair(f, provider)}
      onRetryWorkItem={(f) => void retryWorkItem(f)}
      onReplaceWorkItem={(f, provider) => void replaceWorkItem(f, provider)}
      onAbandonWorkItem={(f) => void abandonWorkItem(f)}
      onSyncWorkItem={(f) => void syncWorkItem(f)}
      onOpenConversation={(conversationId, traceId) =>
        openConversationById(conversationId, traceId, null)}
      onOpenCausalFinding={(findingId) => void openCausalFinding(findingId)}
      onConfigureTracker={openTrackerSetup}
    />
  {/if}
{/if}

<FindingDismissDialog
  bind:open={dismissDialogOpen}
  findings={pendingDismissFindings}
  submit={dismissFindings}
/>

{#if setupTrackerKind}
  <IssueTrackerSetupDialog
    bind:open={trackerSetupOpen}
    projectId={data.projectId}
    kind={setupTrackerKind}
    record={connectors.find((connector) => connector.kind === setupTrackerKind)}
    onChanged={reloadConnectors}
  />
{/if}

<WebhookFormDialog
  bind:open={webhookFormOpen}
  projectId={data.projectId}
  endpoint={webhookFormEndpoint}
/>

<!-- Conversation (trace) detail drawer -->
{#if openedConversationTrace}
  <TraceDetailDrawer
    projectId={data.projectId}
    trace={openedConversationTrace}
    requestedView="trajectory"
    onClose={() => (openedConversationTrace = null)}
  />
{/if}
