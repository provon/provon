import type { FindingQueryStore, FindingFilters } from '@provon/diagnostics/findings/store';
import type { FindingListItem } from '@provon/diagnostics/findings/finding';
import type { FindingSeverity } from '@provon/diagnostics/findings/types';
import { builtinDiagnostic } from '@provon/diagnostics/detectors/catalog';
import type {
  DashboardQueryExecutionOptions,
  DashboardQueryExecutionResult,
  DashboardQueryService,
  DashboardQueryWidgetDefinition,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';
import type { SequentialDashboardWidgetContext } from './execute-dashboard-widgets-sequentially.js';

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

/**
 * Internal fetch size for the Top Open Findings list. The store sorts by
 * global impact / regression priority, which can bury a finding that is
 * severe *within the selected window*; we pull a wider set and re-sort by
 * windowed impact before applying the widget limit.
 */
const FINDING_LIST_INTERNAL_LIMIT = 200;

/**
 * Dashboard query service that answers widgets whose `query.view` is
 * `findings`. It translates the neutral widget query into {@link FindingQueryStore}
 * calls and projects rows that the triage-list and breakdown widgets render.
 *
 * All store calls are scoped to the dashboard window: a finding counts as
 * "active in this window" when its `lastSeenAt` falls within [startMs, endMs).
 * Per-conversation impact is also windowed — a conversation contributes 1 to
 * the finding's row only when at least one of its `detectionTimestamps`
 * falls in the window.
 */
/**
 * Findings widgets are independent store reads, so run them with bounded
 * concurrency instead of strictly sequentially: result indices and per-widget
 * callbacks are preserved, while a typical findings panel finishes in one
 * wave. The cap stays small because the store is the shared metadata database.
 */
const FINDINGS_MAX_CONCURRENT_WIDGETS = 4;

export class FindingsDashboardQueryService implements DashboardQueryService {
  readonly maxConcurrentWidgets = FINDINGS_MAX_CONCURRENT_WIDGETS;

  constructor(private readonly findings: FindingQueryStore) {}

  async executeWidgetsWithPriorRange(
    projectId: string,
    widgets: DashboardQueryWidgetDefinition[],
    startMs: number,
    endMs: number,
    options: DashboardQueryExecutionOptions = {},
  ): Promise<DashboardQueryExecutionResult> {
    const startedAtMs = nowMs();
    const executions: (DashboardWidgetQueryExecution | undefined)[] = new Array(widgets.length);
    const signal = options.signal;
    let nextIndex = 0;

    const runNext = async (): Promise<void> => {
      while (nextIndex < widgets.length) {
        throwIfAborted(signal);
        const index = nextIndex;
        nextIndex += 1;
        const widget = widgets[index]!;
        const startedAtWidget = nowMs();
        try {
          const rows = await this.executeWidget({
            projectId,
            startMs,
            endMs,
            signal,
            widget,
            index,
          });
          const execution: DashboardWidgetQueryExecution = {
            status: 'success',
            index,
            widget,
            result: { rows, trend: null },
            durationMs: elapsedMs(startedAtWidget),
          };
          executions[index] = execution;
          await options.onWidgetResult?.(execution);
        } catch (err) {
          if (isAbortError(err, signal)) throw err;
          const execution: DashboardWidgetQueryExecution = {
            status: 'error',
            index,
            widget,
            error: err,
            durationMs: elapsedMs(startedAtWidget),
          };
          executions[index] = execution;
          await options.onWidgetResult?.(execution);
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(FINDINGS_MAX_CONCURRENT_WIDGETS, widgets.length) },
      () => runNext(),
    );
    await Promise.all(workers);

    return {
      widgets: executions.filter((execution): execution is DashboardWidgetQueryExecution =>
        Boolean(execution),
      ),
      aborted: false,
      durationMs: elapsedMs(startedAtMs),
    };
  }

  private async executeWidget(
    context: SequentialDashboardWidgetContext,
  ): Promise<Record<string, unknown>[]> {
    const { projectId, widget, startMs, endMs } = context;
    const dimensions = widget.query.dimensions ?? [];
    const filters: FindingFilters = {
      ...toFindingFilters(widget),
      lastSeenAfter: startMs,
      lastSeenBefore: endMs,
    };

    if (dimensions.length === 0) {
      const counts = await this.findings.getFindingFilterCounts(projectId, filters);
      const active = filters.queue ? counts.byQueue[filters.queue] : counts.byQueue.active;
      return [{ metric_value: active }];
    }

    const dimension = dimensions[0]!;
    if (dimension === 'finding') {
      return this.listFindingRows(projectId, widget, filters, startMs, endMs);
    }
    if (dimension === 'severity') {
      return this.breakdownBySeverity(projectId, filters);
    }
    if (dimension === 'category') {
      return this.breakdownByCategory(projectId, filters);
    }
    throw new Error(`Unsupported findings dimension: ${dimension}`);
  }

  private async listFindingRows(
    projectId: string,
    widget: DashboardQueryWidgetDefinition,
    filters: FindingFilters,
    startMs: number,
    endMs: number,
  ): Promise<Record<string, unknown>[]> {
    const requestedLimit = widget.query.limit ?? 10;
    const page = await this.findings.listFindings(projectId, {
      ...filters,
      limit: FINDING_LIST_INTERNAL_LIMIT,
    });
    const categoryFilter = categoryFilterValue(widget);
    const findings = categoryFilter
      ? page.items.filter((finding) => matchesCategory(finding.categoryKey, categoryFilter))
      : page.items;

    const rows = findings.map((finding: FindingListItem) => {
      const category = builtinDiagnostic(finding.categoryKey);
      const windowedImpact = countConversationsWithDetectionInWindow(finding, startMs, endMs);
      return {
        metric_value: windowedImpact,
        finding: finding.id,
        title: finding.title,
        severity: finding.severity,
        category_key: finding.categoryKey,
        category_label: category.label,
        impact_count: windowedImpact,
        first_seen_at: finding.firstSeenAt,
        last_seen_at: finding.lastSeenAt,
      };
    });

    rows.sort(
      (a, b) =>
        (b.metric_value as number) - (a.metric_value as number) ||
        SEVERITY_RANK[b.severity as FindingSeverity] -
          SEVERITY_RANK[a.severity as FindingSeverity] ||
        (b.last_seen_at as number) - (a.last_seen_at as number),
    );
    return rows.slice(0, requestedLimit);
  }

  private async breakdownBySeverity(
    projectId: string,
    filters: FindingFilters,
  ): Promise<Record<string, unknown>[]> {
    const counts = await this.findings.getFindingFilterCounts(projectId, filters);
    const order: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
    return order
      .filter((severity) => (counts.bySeverity[severity] ?? 0) > 0)
      .map((severity) => ({
        metric_value: counts.bySeverity[severity]!,
        severity,
        label: severity,
      }));
  }

  private async breakdownByCategory(
    projectId: string,
    filters: FindingFilters,
  ): Promise<Record<string, unknown>[]> {
    const page = await this.findings.listFindings(projectId, {
      ...filters,
      limit: FINDING_LIST_INTERNAL_LIMIT,
    });
    const totals = new Map<string, number>();
    for (const finding of page.items) {
      totals.set(finding.categoryKey, (totals.get(finding.categoryKey) ?? 0) + 1);
    }
    return [...totals.entries()]
      .map(([categoryKey, count]) => ({
        metric_value: count,
        category: categoryKey,
        label: builtinDiagnostic(categoryKey).label,
      }))
      .sort((a, b) => (b.metric_value as number) - (a.metric_value as number));
  }
}

/**
 * Counts conversations that have at least one detection timestamp in
 * [startMs, endMs). A conversation with detections only outside the window
 * does not count toward this finding's windowed impact.
 */
function countConversationsWithDetectionInWindow(
  finding: FindingListItem,
  startMs: number,
  endMs: number,
): number {
  let count = 0;
  for (const occurrence of finding.conversationOccurrences) {
    const hitsWindow = occurrence.detectionTimestamps.some((ts) => ts >= startMs && ts < endMs);
    if (hitsWindow) count += 1;
  }
  return count;
}

function toFindingFilters(widget: DashboardQueryWidgetDefinition): FindingFilters {
  const filters: FindingFilters = {};
  for (const filter of widget.query.filters ?? []) {
    if (filter.column === 'queue') {
      if (filter.operator === 'eq' && typeof filter.value === 'string') {
        filters.queue = filter.value as FindingFilters['queue'];
      }
    } else if (filter.column === 'severity') {
      if (filter.operator === 'eq' && typeof filter.value === 'string') {
        filters.severities = [filter.value as FindingSeverity];
      } else if (filter.operator === 'neq' && typeof filter.value === 'string') {
        const excluded = filter.value as FindingSeverity;
        filters.severities = (
          ['critical', 'high', 'medium', 'low', 'info'] as FindingSeverity[]
        ).filter((severity) => severity !== excluded);
      }
    }
  }
  return filters;
}

function categoryFilterValue(widget: DashboardQueryWidgetDefinition): {
  operator: 'eq' | 'contains';
  value: string;
} | null {
  for (const filter of widget.query.filters ?? []) {
    if (filter.column !== 'category') continue;
    if (typeof filter.value !== 'string') continue;
    if (filter.operator === 'eq' || filter.operator === 'contains') {
      return { operator: filter.operator, value: filter.value };
    }
  }
  return null;
}

function matchesCategory(
  categoryKey: string,
  filter: { operator: 'eq' | 'contains'; value: string },
): boolean {
  if (filter.operator === 'eq') return categoryKey === filter.value;
  return categoryKey.includes(filter.value);
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function elapsedMs(startedAtMs: number): number {
  return Math.max(0, nowMs() - startedAtMs);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error('Dashboard query aborted');
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')),
  );
}
