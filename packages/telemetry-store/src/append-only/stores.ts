import type { OTelLogRecord, OTelMetricPoint, OTelSpan } from '@provon/telemetry-schema';
import type { ListLogOptions, ListLogResult, LogStore } from '@provon/observability/log-store';
import type {
  ListMetricOptions,
  ListMetricResult,
  MetricStore,
} from '@provon/observability/metric-store';
import type {
  BudgetedSpanResult,
  BudgetedTraceReadOptions,
  SpanListOptions,
  SpanListResult,
  TraceOverview,
  TraceOverviewOptions,
  TraceReadOptions,
  PreparedSpanWrite,
  TraceStore,
} from '@provon/observability/trace/store';
import type {
  TelemetryAppendOptions,
  TelemetryAppendSource,
} from '@provon/observability/telemetry-append';
import { hash, stableStringify } from '@provon/observability/telemetry-identity';
import {
  cacheProjectOrganizationResolutions,
  type ProjectOrganizationResolver,
} from '../tenant/tenant-telemetry.js';
import type { TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  telemetryLogRowsForBatchIterable,
  telemetryMetricRowsForBatchIterable,
  telemetrySpanRow,
} from '../ingestion/row-projections.js';
import { createDuckDBLogStore } from '../logs/log-store.js';
import { createDuckDBMetricStore } from '../metrics/metric-store.js';
import {
  telemetryOrgTables,
  type TelemetryOrgTableNames,
  type TelemetryOrgTables,
} from '../schema/org-tables.js';
import type { TraceSummaryWritableRow } from '../summaries/writable-rows.js';
import { createDuckDBTraceStore } from '../traces/trace-store.js';
import type { TelemetryWarehouseExecutor, TelemetryWarehouseRows } from '../warehouse.js';

const APPEND_ONLY_WRITE_CHUNK_ROWS = 2_000;

export type AppendOnlyTelemetryPayloadRetentionPolicy = 'all' | 'projected-only';

export type AppendOnlyTelemetryTables = TelemetryOrgTables;

export interface AppendOnlyTelemetryStoresOptions {
  readonly readExecutor: TelemetryQueryExecutor;
  readonly writeExecutor: TelemetryWarehouseExecutor;
  readonly tables?: TelemetryOrgTableNames;
  readonly payloadRetentionPolicy?: AppendOnlyTelemetryPayloadRetentionPolicy;
  readonly projectOrganizations: ProjectOrganizationResolver;
}

export interface AppendOnlyTelemetryStores {
  readonly traceStore: TraceStore;
  readonly logStore: LogStore;
  readonly metricStore: MetricStore;
}

export interface TraceSummaryAppender {
  appendTraceSummaries(projectId: string, rows: readonly TraceSummaryWritableRow[]): Promise<void>;
}

export function createAppendOnlyTelemetryStores(
  opts: AppendOnlyTelemetryStoresOptions,
): AppendOnlyTelemetryStores {
  // One resolver cache shared by every store: a tick full of chunks and reads
  // for the same project resolves its organization once instead of once per
  // chunk and once per reader call.
  const sharedOpts: AppendOnlyTelemetryStoresOptions = {
    ...opts,
    projectOrganizations: cacheProjectOrganizationResolutions(opts.projectOrganizations),
  };
  return {
    traceStore: new AppendOnlyTraceStore(sharedOpts),
    logStore: new AppendOnlyLogStore(sharedOpts),
    metricStore: new AppendOnlyMetricStore(sharedOpts),
  };
}

export function createTraceSummaryAppender(
  writeExecutor: TelemetryWarehouseExecutor,
  projectOrganizations: ProjectOrganizationResolver,
): TraceSummaryAppender {
  return new AppendOnlyTraceSummaryAppender(
    writeExecutor,
    cacheProjectOrganizationResolutions(projectOrganizations),
  );
}

class AppendOnlyTraceSummaryAppender implements TraceSummaryAppender {
  constructor(
    private readonly writeExecutor: TelemetryWarehouseExecutor,
    private readonly projectOrganizations: ProjectOrganizationResolver,
  ) {}

  async appendTraceSummaries(
    projectId: string,
    rows: readonly TraceSummaryWritableRow[],
  ): Promise<void> {
    const warehouseRows = {
      traceSummaries: rows as unknown as readonly Record<string, unknown>[],
    };
    await appendWarehouseRows(
      this.writeExecutor,
      await this.projectOrganizations.resolveOrganizationId(projectId),
      warehouseRows,
      traceSummaryAppendSources(warehouseRows),
    );
  }
}

class AppendOnlyTraceStore implements TraceStore {
  constructor(private readonly opts: AppendOnlyTelemetryStoresOptions) {}

  async appendSpans(
    projectId: string,
    spans: PreparedSpanWrite[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    if (spans.length === 0) return;
    const now = Date.now();
    const retainPayload = shouldRetainTelemetryPayload(this.opts.payloadRetentionPolicy);
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    let offset = 0;
    for (const chunk of chunkIterable(spans, APPEND_ONLY_WRITE_CHUNK_ROWS)) {
      const sources = appendSourcesForRange(options?.sources, offset, chunk.length);
      await appendWarehouseRows(
        this.opts.writeExecutor,
        organizationId,
        {
          spans: chunk.map((span) => telemetrySpanRow(projectId, span, now, { retainPayload })),
        },
        sources,
      );
      offset += chunk.length;
    }
  }

  async listTraceSpans(projectId: string, traceId: string): Promise<OTelSpan[]> {
    return (await this.reader(projectId)).listTraceSpans(projectId, traceId);
  }

  async listTraceSpansForTraceIds(
    projectId: string,
    traceIds: readonly string[],
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult> {
    return (await this.reader(projectId)).listTraceSpansForTraceIds(projectId, traceIds, opts);
  }

  async listTaskRunSpans(
    projectId: string,
    taskRunId: string,
    opts: BudgetedTraceReadOptions,
  ): Promise<BudgetedSpanResult> {
    return (await this.reader(projectId)).listTaskRunSpans(projectId, taskRunId, opts);
  }

  async listTraceSpansByKeys(
    projectId: string,
    keys: Parameters<TraceStore['listTraceSpansByKeys']>[1],
    opts?: Parameters<TraceStore['listTraceSpansByKeys']>[2],
  ): ReturnType<TraceStore['listTraceSpansByKeys']> {
    return (await this.reader(projectId)).listTraceSpansByKeys(projectId, keys, opts);
  }

  async listTraceSpansPage(
    projectId: string,
    traceId: string,
    opts?: Parameters<TraceStore['listTraceSpansPage']>[2],
  ): ReturnType<TraceStore['listTraceSpansPage']> {
    return (await this.reader(projectId)).listTraceSpansPage(projectId, traceId, opts);
  }

  async getTraceOverview(
    projectId: string,
    traceId: string,
    opts?: TraceOverviewOptions,
  ): Promise<TraceOverview | null> {
    return (await this.reader(projectId)).getTraceOverview(projectId, traceId, opts);
  }

  async getTraceRootSpanIds(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    return (await this.reader(projectId)).getTraceRootSpanIds(projectId, traceIds);
  }

  async getSpan(
    projectId: string,
    traceId: string,
    spanId: string,
    opts?: TraceReadOptions,
  ): Promise<OTelSpan | null> {
    return (await this.reader(projectId)).getSpan(projectId, traceId, spanId, opts);
  }

  async getConversationSpan(
    projectId: string,
    conversationId: string,
    spanId: string,
    opts?: Pick<TraceReadOptions, 'signal' | 'range'>,
  ): Promise<OTelSpan | null> {
    return (await this.reader(projectId)).getConversationSpan(
      projectId,
      conversationId,
      spanId,
      opts,
    );
  }

  async listSpans(projectId: string, opts?: SpanListOptions): Promise<SpanListResult> {
    return (await this.reader(projectId)).listSpans(projectId, opts);
  }

  async countSpans(projectId: string): Promise<number> {
    return (await this.reader(projectId)).countSpans(projectId);
  }

  clear(): Promise<void> {
    return Promise.reject(new Error('Append-only telemetry storage cannot be cleared'));
  }

  private async reader(projectId: string): Promise<TraceStore> {
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, this.opts.tables);
    return createDuckDBTraceStore({
      executor: this.opts.readExecutor,
      table: tables.spansTable,
      traceSummariesTable: tables.traceSummariesTable,
      tableShape: 'append-only',
    });
  }
}

class AppendOnlyLogStore implements LogStore {
  constructor(private readonly opts: AppendOnlyTelemetryStoresOptions) {}

  async appendLogs(
    projectId: string,
    logs: OTelLogRecord[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    if (logs.length === 0) return;
    const now = Date.now();
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    let offset = 0;
    for (const chunk of chunkIterable(logs, APPEND_ONLY_WRITE_CHUNK_ROWS)) {
      const sources = appendSourcesForRange(options?.sources, offset, chunk.length);
      await appendWarehouseRows(
        this.opts.writeExecutor,
        organizationId,
        {
          logs: [...telemetryLogRowsForBatchIterable(projectId, chunk, now)],
        },
        sources,
      );
      offset += chunk.length;
    }
  }

  async listLogs(projectId: string, opts?: ListLogOptions): Promise<ListLogResult> {
    return (await this.reader(projectId)).listLogs(projectId, opts);
  }

  async countLogs(projectId: string): Promise<number> {
    return (await this.reader(projectId)).countLogs(projectId);
  }

  clearLogs(): Promise<void> {
    return Promise.reject(new Error('Append-only telemetry storage cannot be cleared'));
  }

  private async reader(projectId: string): Promise<LogStore> {
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, this.opts.tables);
    return createDuckDBLogStore({
      executor: this.opts.readExecutor,
      logsTable: tables.logsTable,
      tableShape: 'append-only',
    });
  }
}

class AppendOnlyMetricStore implements MetricStore {
  constructor(private readonly opts: AppendOnlyTelemetryStoresOptions) {}

  async appendMetrics(
    projectId: string,
    metrics: OTelMetricPoint[],
    options?: TelemetryAppendOptions,
  ): Promise<void> {
    if (metrics.length === 0) return;
    const now = Date.now();
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    let offset = 0;
    for (const chunk of chunkIterable(metrics, APPEND_ONLY_WRITE_CHUNK_ROWS)) {
      const sources = appendSourcesForRange(options?.sources, offset, chunk.length);
      await appendWarehouseRows(
        this.opts.writeExecutor,
        organizationId,
        {
          metrics: [...telemetryMetricRowsForBatchIterable(projectId, chunk, now)],
        },
        sources,
      );
      offset += chunk.length;
    }
  }

  async listMetrics(projectId: string, opts?: ListMetricOptions): Promise<ListMetricResult> {
    return (await this.reader(projectId)).listMetrics(projectId, opts);
  }

  async countMetrics(projectId: string): Promise<number> {
    return (await this.reader(projectId)).countMetrics(projectId);
  }

  clearMetrics(): Promise<void> {
    return Promise.reject(new Error('Append-only telemetry storage cannot be cleared'));
  }

  private async reader(projectId: string): Promise<MetricStore> {
    const organizationId = await this.opts.projectOrganizations.resolveOrganizationId(projectId);
    const tables = telemetryOrgTables(organizationId, this.opts.tables);
    return createDuckDBMetricStore({
      executor: this.opts.readExecutor,
      metricsTable: tables.metricsTable,
      tableShape: 'append-only',
    });
  }
}

async function appendWarehouseRows(
  writeExecutor: TelemetryWarehouseExecutor,
  organizationId: string,
  rows: TelemetryWarehouseRows,
  sources?: readonly TelemetryAppendSource[],
): Promise<void> {
  const nonEmptyRows = compactRows(rows);
  if (Object.keys(nonEmptyRows).length === 0) return;
  await writeExecutor.appendRows({
    organizationId,
    rows: nonEmptyRows,
    ...(sources && sources.length > 0 ? { sources } : {}),
  });
}

function compactRows(rows: TelemetryWarehouseRows): TelemetryWarehouseRows {
  const compacted: Record<string, readonly Record<string, unknown>[]> = {};
  for (const [key, value] of Object.entries(rows)) {
    if (Array.isArray(value) && value.length > 0) compacted[key] = value;
  }
  return compacted;
}

function traceSummaryAppendSources(
  rows: TelemetryWarehouseRows,
): TelemetryAppendSource[] | undefined {
  const traceSummaries = rows.traceSummaries;
  if (!traceSummaries || traceSummaries.length === 0) return undefined;
  return traceSummaries.map((row) => {
    const projectId = requiredSourcePart(row['project_id'], 'project_id');
    const traceId = requiredSourcePart(row['trace_id'], 'trace_id');
    requiredSourcePart(row['updated_at'], 'updated_at');
    return {
      jobId: `trace-summary:${traceId}`,
      idempotencyKey: `trace-summary:v1:${projectId}:${traceId}:${hash(stableStringify(row))}`,
      firstRecordIndex: 0,
      recordCount: 1,
    };
  });
}

function requiredSourcePart(value: unknown, name: string): string {
  if (
    (typeof value === 'string' && value.trim().length > 0) ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return String(value);
  }
  throw new Error(`Telemetry summary row is missing idempotency field: ${name}`);
}

function shouldRetainTelemetryPayload(
  policy: AppendOnlyTelemetryPayloadRetentionPolicy | undefined,
): boolean {
  return (policy ?? 'all') === 'all';
}

function* chunkIterable<T>(items: Iterable<T>, size: number): Generator<T[]> {
  const chunkSize = Math.max(1, Math.floor(size));
  let chunk: T[] = [];
  for (const item of items) {
    chunk.push(item);
    if (chunk.length >= chunkSize) {
      yield chunk;
      chunk = [];
    }
  }
  if (chunk.length > 0) yield chunk;
}

function appendSourcesForRange(
  sources: readonly TelemetryAppendSource[] | undefined,
  start: number,
  length: number,
): TelemetryAppendSource[] | undefined {
  if (!sources || sources.length === 0 || length <= 0) return undefined;
  const end = start + length;
  const out: TelemetryAppendSource[] = [];
  let cursor = 0;
  for (const source of sources) {
    const sourceStart = cursor;
    const sourceEnd = cursor + source.recordCount;
    const overlapStart = Math.max(start, sourceStart);
    const overlapEnd = Math.min(end, sourceEnd);
    if (overlapStart < overlapEnd) {
      out.push({
        jobId: source.jobId,
        idempotencyKey: source.idempotencyKey,
        firstRecordIndex: source.firstRecordIndex + (overlapStart - sourceStart),
        recordCount: overlapEnd - overlapStart,
      });
    }
    cursor = sourceEnd;
    if (cursor >= end) break;
  }
  return out.length > 0 ? out : undefined;
}
