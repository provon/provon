import { describe, expect, it, vi } from 'vitest';
import type {
  DashboardQueryService,
  DashboardQueryWidgetDefinition,
} from '@provon/observability/dashboards/query-service';
import type {
  Finding,
  FindingFilterCounts,
  FindingFilters,
  FindingListOptions,
  FindingPage,
  FindingQueryStore,
  FindingSeverity,
} from '@provon/diagnostics/findings/store';
import type { FindingConversationOccurrence } from '@provon/diagnostics/findings/occurrences';
import { builtinDiagnostic } from '@provon/diagnostics/detectors/catalog';
import { FindingsDashboardQueryService } from './findings-query-service.js';

function occurrence(
  conversationId: string,
  detectionTimestamps: number[],
): FindingConversationOccurrence {
  return {
    conversationId,
    latestTraceId: `trace-${conversationId}`,
    detectionTimestamps,
    trimmedDetectionCount: 0,
  };
}

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'finding_1',
    title: 'Sample finding',
    summary: null,
    evidenceRefs: [],
    confidence: 0.9,
    metadata: {},
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    rootCauseSummary: null,
    suggestedFix: null,
    severity: 'high',
    reviewStatus: 'active',
    dismissalReason: null,
    resolutionStatus: 'active',
    clusterFingerprint: 'fp_1',
    fingerprintVersion: 1,
    score: 1,
    firstSeenAt: 1000,
    lastSeenAt: 2000,
    conversationOccurrences: [occurrence('c1', [50]), occurrence('c2', [60])],
    diagnosticAnchor: null,
    evidenceWindow: { start: 0, end: 1000 },
    analysisRevision: 'rev_1',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: 1000,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

interface FakeFindingStoreOptions {
  counts?: Partial<FindingFilterCounts>;
  findings?: Finding[];
}

function fakeFindingStore(opts: FakeFindingStoreOptions = {}) {
  const listSpy =
    vi.fn<(projectId: string, options?: FindingListOptions) => Promise<FindingPage>>();
  const countsSpy =
    vi.fn<(projectId: string, filters?: FindingFilters) => Promise<FindingFilterCounts>>();

  listSpy.mockImplementation(async (_projectId, options) => {
    const limit = options?.limit ?? 200;
    return {
      items: opts.findings?.slice(0, limit) ?? [],
      limit,
      nextCursor: null,
    };
  });
  countsSpy.mockImplementation(
    async (): Promise<FindingFilterCounts> => ({
      byQueue: { active: 8, resolved: 2, ignored: 1, ...opts.counts?.byQueue },
      bySeverity: {
        critical: 1,
        high: 2,
        medium: 3,
        low: 1,
        info: 1,
        ...opts.counts?.bySeverity,
      },
      byStage: opts.counts?.byStage ?? {},
      byTracker: opts.counts?.byTracker ?? {},
    }),
  );

  const store: FindingQueryStore = {
    getFinding: async () => null,
    listFindings: listSpy,
    getFindingFilterCounts: countsSpy,
    getFindingStats: async () => ({ startMs: 0, endMs: 0, bucketMs: 0, buckets: [] }),
    listCurrentCausalRelations: async () => [],
    getReviewHistory: async () => [],
  };
  return { store, listSpy, countsSpy };
}

function widget(
  overrides: Partial<DashboardQueryWidgetDefinition> = {},
): DashboardQueryWidgetDefinition {
  return {
    id: 'w1',
    title: 'Findings',
    query: { view: 'findings', shape: 'single', metric: 'open_findings' },
    ...overrides,
  };
}

const WINDOW_START = 1000;
const WINDOW_END = 2000;

async function runRow(
  service: DashboardQueryService,
  w: DashboardQueryWidgetDefinition,
): Promise<Record<string, unknown>> {
  const result = await service.executeWidgetsWithPriorRange(
    'project_1',
    [w],
    WINDOW_START,
    WINDOW_END,
  );
  expect(result.widgets).toHaveLength(1);
  const execution = result.widgets[0]!;
  expect(execution.status).toBe('success');
  return (execution as { result: { rows: Record<string, unknown>[] } }).result.rows[0]!;
}

async function runRows(
  service: DashboardQueryService,
  w: DashboardQueryWidgetDefinition,
): Promise<Record<string, unknown>[]> {
  const result = await service.executeWidgetsWithPriorRange(
    'project_1',
    [w],
    WINDOW_START,
    WINDOW_END,
  );
  expect(result.widgets).toHaveLength(1);
  const execution = result.widgets[0]!;
  expect(execution.status).toBe('success');
  return (execution as { result: { rows: Record<string, unknown>[] } }).result.rows;
}

describe('FindingsDashboardQueryService', () => {
  it('passes lastSeenAfter/lastSeenBefore to the counts store for a single-shape widget', async () => {
    const { store, countsSpy } = fakeFindingStore({
      counts: { byQueue: { active: 8, resolved: 2, ignored: 1, all: 11 } },
    });
    const service = new FindingsDashboardQueryService(store);

    const row = await runRow(
      service,
      widget({ query: { view: 'findings', shape: 'single', metric: 'open_findings' } }),
    );

    expect(row.metric_value).toBe(8);
    expect(countsSpy).toHaveBeenCalledWith('project_1', {
      lastSeenAfter: WINDOW_START,
      lastSeenBefore: WINDOW_END,
    });
  });

  it('projects finding rows with windowed impact and metadata for breakdown by finding', async () => {
    const findings = [
      makeFinding({
        id: 'finding_a',
        title: 'Egress timeouts',
        severity: 'critical',
        categoryKey: 'runtime-interruption',
        firstSeenAt: 100,
        lastSeenAt: 1900,
        // c1 has a detection inside the window, c2 outside, c3 inside → 2 in-window
        conversationOccurrences: [
          occurrence('c1', [1500]),
          occurrence('c2', [500]),
          occurrence('c3', [1800]),
        ],
      }),
    ];
    const { store } = fakeFindingStore({ findings });
    const service = new FindingsDashboardQueryService(store);

    const row = await runRow(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'queue', operator: 'eq', value: 'active' }],
          limit: 5,
        },
      }),
    );

    expect(row).toMatchObject({
      finding: 'finding_a',
      title: 'Egress timeouts',
      severity: 'critical',
      category_key: 'runtime-interruption',
      category_label: builtinDiagnostic('runtime-interruption').label,
      impact_count: 2,
      first_seen_at: 100,
      last_seen_at: 1900,
      metric_value: 2,
    });
  });

  it('counts a conversation once when it has multiple detections inside the window', async () => {
    const findings = [
      makeFinding({
        id: 'finding_dup',
        conversationOccurrences: [
          occurrence('c1', [1200, 1500, 1800]), // three detections in window, one conversation
        ],
      }),
    ];
    const { store } = fakeFindingStore({ findings });
    const service = new FindingsDashboardQueryService(store);

    const row = await runRow(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
        },
      }),
    );

    expect(row.impact_count).toBe(1);
    expect(row.metric_value).toBe(1);
  });

  it('does not count conversations whose detections fall entirely outside the window', async () => {
    const findings = [
      makeFinding({
        id: 'finding_stale',
        conversationOccurrences: [
          occurrence('c_old', [100, 200, 300]), // all < WINDOW_START
        ],
      }),
    ];
    const { store } = fakeFindingStore({ findings });
    const service = new FindingsDashboardQueryService(store);

    const row = await runRow(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
        },
      }),
    );

    expect(row.impact_count).toBe(0);
    expect(row.metric_value).toBe(0);
  });

  it('passes an eq queue filter and window bounds through to listFindings', async () => {
    const { store, listSpy } = fakeFindingStore({ findings: [makeFinding()] });
    const service = new FindingsDashboardQueryService(store);

    await runRow(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'queue', operator: 'eq', value: 'resolved' }],
        },
      }),
    );

    expect(listSpy).toHaveBeenCalledWith(
      'project_1',
      expect.objectContaining({
        queue: 'resolved',
        lastSeenAfter: WINDOW_START,
        lastSeenBefore: WINDOW_END,
      }),
    );
  });

  it('maps severity eq to a single-element severities list and neq to all others', async () => {
    const { store: eqStore, listSpy: eqList } = fakeFindingStore({ findings: [makeFinding()] });
    const eqService = new FindingsDashboardQueryService(eqStore);
    await runRow(
      eqService,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'severity', operator: 'eq', value: 'critical' }],
        },
      }),
    );
    expect(eqList).toHaveBeenCalledWith(
      'project_1',
      expect.objectContaining({ severities: ['critical'] }),
    );

    const { store: neqStore, listSpy: neqList } = fakeFindingStore({ findings: [makeFinding()] });
    const neqService = new FindingsDashboardQueryService(neqStore);
    await runRow(
      neqService,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'severity', operator: 'neq', value: 'info' }],
        },
      }),
    );
    expect(neqList).toHaveBeenCalledWith(
      'project_1',
      expect.objectContaining({
        severities: ['critical', 'high', 'medium', 'low'],
      }),
    );
  });

  it('sorts findings by windowed impact, then severity, then lastSeen, and applies the widget limit', async () => {
    const findings = [
      makeFinding({
        id: 'low-impact-but-recent',
        severity: 'high',
        lastSeenAt: 1950,
        conversationOccurrences: [occurrence('c1', [1100])], // 1 in-window
      }),
      makeFinding({
        id: 'high-impact-but-old',
        severity: 'low',
        lastSeenAt: 1100,
        conversationOccurrences: [
          occurrence('c2', [1200]),
          occurrence('c3', [1300]),
          occurrence('c4', [1400]),
        ], // 3 in-window
      }),
      makeFinding({
        id: 'critical-mid-impact',
        severity: 'critical',
        lastSeenAt: 1500,
        conversationOccurrences: [occurrence('c5', [1250]), occurrence('c6', [1350])], // 2 in-window
      }),
    ];
    const { store } = fakeFindingStore({ findings });
    const service = new FindingsDashboardQueryService(store);

    const rows = await runRows(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          limit: 2,
        },
      }),
    );

    // Sort: 3 (high-impact-but-old) → 2 (critical-mid-impact) → 1 (low-impact).
    // Limit 2 drops the last one.
    expect(rows.map((r) => r.finding)).toEqual(['high-impact-but-old', 'critical-mid-impact']);
    expect(rows.map((r) => r.metric_value)).toEqual([3, 2]);
  });

  it('filters finding rows by category eq and contains after the store call', async () => {
    const findings = [
      makeFinding({ id: 'f_a', categoryKey: 'runtime-interruption' }),
      makeFinding({ id: 'f_b', categoryKey: 'tool-result-misread' }),
      makeFinding({ id: 'f_c', categoryKey: 'retrieval-insufficient' }),
    ];
    const { store: eqStore } = fakeFindingStore({ findings });
    const eqService = new FindingsDashboardQueryService(eqStore);
    const eqRows = await runRows(
      eqService,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'category', operator: 'eq', value: 'runtime-interruption' }],
        },
      }),
    );
    expect(eqRows.map((r) => r.finding)).toEqual(['f_a']);

    const { store: containsStore } = fakeFindingStore({ findings });
    const containsService = new FindingsDashboardQueryService(containsStore);
    const containsRows = await runRows(
      containsService,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['finding'],
          filters: [{ column: 'category', operator: 'contains', value: 'runtime' }],
        },
      }),
    );
    expect(containsRows.map((r) => r.finding).sort()).toEqual(['f_a']);
  });

  it('aggregates breakdown by severity in critical→info order, dropping zero buckets, scoped to window', async () => {
    const { store, countsSpy } = fakeFindingStore({
      counts: {
        bySeverity: { critical: 2, high: 0, medium: 1, low: 0, info: 4 },
      },
    });
    const service = new FindingsDashboardQueryService(store);

    const rows = await runRows(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['severity'],
        },
      }),
    );
    expect(rows.map((r) => r.severity)).toEqual(['critical', 'medium', 'info']);
    expect(rows.map((r) => r.metric_value)).toEqual([2, 1, 4]);
    expect(countsSpy).toHaveBeenCalledWith('project_1', {
      lastSeenAfter: WINDOW_START,
      lastSeenBefore: WINDOW_END,
    });
  });

  it('aggregates breakdown by category by counting window-scoped findings and sorts by count desc', async () => {
    const findings = [
      makeFinding({ id: 'a', categoryKey: 'runtime-interruption' }),
      makeFinding({ id: 'b', categoryKey: 'runtime-interruption' }),
      makeFinding({ id: 'c', categoryKey: 'tool-result-misread' }),
    ];
    const { store, listSpy } = fakeFindingStore({ findings });
    const service = new FindingsDashboardQueryService(store);

    const rows = await runRows(
      service,
      widget({
        query: {
          view: 'findings',
          shape: 'breakdown',
          metric: 'open_findings',
          dimensions: ['category'],
        },
      }),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        category: 'runtime-interruption',
        metric_value: 2,
        label: builtinDiagnostic('runtime-interruption').label,
      }),
      expect.objectContaining({
        category: 'tool-result-misread',
        metric_value: 1,
        label: builtinDiagnostic('tool-result-misread').label,
      }),
    ]);
    expect(listSpy).toHaveBeenCalledWith(
      'project_1',
      expect.objectContaining({
        lastSeenAfter: WINDOW_START,
        lastSeenBefore: WINDOW_END,
      }),
    );
  });

  it('returns an error execution for an unsupported findings dimension', async () => {
    const { store } = fakeFindingStore();
    const service = new FindingsDashboardQueryService(store);

    const result = await service.executeWidgetsWithPriorRange(
      'project_1',
      [
        widget({
          query: {
            view: 'findings',
            shape: 'breakdown',
            metric: 'open_findings',
            dimensions: ['owner'] as unknown as FindingSeverity[],
          },
        }),
      ],
      WINDOW_START,
      WINDOW_END,
    );
    expect(result.widgets[0]!.status).toBe('error');
    expect((result.widgets[0] as { error: Error }).error.message).toMatch(
      /Unsupported findings dimension/,
    );
  });
});
