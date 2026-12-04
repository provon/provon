import { Command } from 'commander';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { numberOption, parsePositiveInteger, stringOption } from '../parsing.js';
import { writeSuccess } from '../output.js';

interface TraceListResponse {
  traces?: Array<Record<string, unknown>>;
  pagination?: Record<string, unknown>;
}

interface TraceSpansResponse {
  spans?: Array<Record<string, unknown>>;
  pagination?: { nextCursor?: string | null };
}

interface TraceOverviewResponse {
  summary?: Record<string, unknown> | null;
  spanSummaries?: Array<Record<string, unknown>>;
  totalSpanCount?: number;
  hasMoreSpans?: boolean;
  nextSpanCursor?: string | null;
}

export function registerTraceCommands(program: Command, runtime: CliRuntime): void {
  const traces = new Command('traces').description('Query, search, and summarize trace data.');
  configureCommandIo(traces, runtime);

  const listCommand = traces
    .command('list')
    .description('List trace summaries from the trace read model.')
    .option('--limit <n>', 'maximum traces to return', parsePositiveInteger, 20)
    .option('--cursor <cursor>', 'pagination cursor from a previous response')
    .option('--query <text>', 'trace search text')
    .option('--search-type <types>', 'comma-separated search types, e.g. trace-id,span-name')
    .option('--range <range>', 'relative or explicit trace range', '1h')
    .option('--level <levels>', 'comma-separated levels: ok,error,unknown');
  listCommand.action((options: Record<string, unknown>) =>
    runApiAction(runtime, listCommand, async (client) => {
      const result = await client.listTraces<TraceListResponse>({
        limit: numberOption(options['limit']) ?? 20,
        cursor: stringOption(options['cursor']),
        query: stringOption(options['query']),
        searchType: stringOption(options['searchType']),
        range: stringOption(options['range']) ?? '1h',
        level: stringOption(options['level']),
      });
      writeSuccess(runtime, result);
    }),
  );

  const searchCommand = traces
    .command('search')
    .description('Search trace summaries by trace id, span id, content, operation, or user.')
    .argument('<query>', 'search text')
    .option('--limit <n>', 'maximum traces to return', parsePositiveInteger, 20)
    .option('--cursor <cursor>', 'pagination cursor from a previous response')
    .option(
      '--search-type <types>',
      'comma-separated search types',
      'trace-id,span-name,operation-name,content',
    )
    .option('--range <range>', 'relative or explicit trace range', '1h')
    .option('--level <levels>', 'comma-separated levels: ok,error,unknown');
  searchCommand.action((query: string, options: Record<string, unknown>) =>
    runApiAction(runtime, searchCommand, async (client) => {
      const result = await client.listTraces<TraceListResponse>({
        limit: numberOption(options['limit']) ?? 20,
        cursor: stringOption(options['cursor']),
        query,
        searchType: stringOption(options['searchType']),
        range: stringOption(options['range']) ?? '1h',
        level: stringOption(options['level']),
      });
      writeSuccess(runtime, { query, ...result });
    }),
  );

  const getCommand = traces
    .command('get')
    .description('Fetch raw spans for a trace id.')
    .argument('<trace-id>', 'trace id');
  getCommand.action((traceId: string) =>
    runApiAction(runtime, getCommand, async (client) => {
      const spans = await fetchAllTraceSpans(client, traceId);
      writeSuccess(runtime, { traceId, spans });
    }),
  );

  const overviewCommand = traces
    .command('overview')
    .description('Fetch a trace overview and paginated span summaries.')
    .argument('<trace-id>', 'trace id')
    .option('--limit <n>', 'maximum span summaries', parsePositiveInteger, 100)
    .option('--cursor <cursor>', 'span summary cursor from a previous response');
  overviewCommand.action((traceId: string, options: Record<string, unknown>) =>
    runApiAction(runtime, overviewCommand, async (client) => {
      const overview = await client.getTraceOverview<unknown>(traceId, {
        limit: numberOption(options['limit']) ?? 100,
        cursor: stringOption(options['cursor']),
      });
      writeSuccess(runtime, { traceId, overview });
    }),
  );

  const summarizeCommand = traces
    .command('summarize')
    .description('Return a compact telemetry summary for a remote trace id.')
    .argument('<trace-id>', 'trace id')
    .option('--limit <n>', 'maximum span summaries to fetch', parsePositiveInteger, 200)
    .option('--top <n>', 'number of slowest spans to include', parsePositiveInteger, 5);
  summarizeCommand.action((traceId: string, options: Record<string, unknown>) =>
    runApiAction(runtime, summarizeCommand, async (client) => {
      const overview = await client.getTraceOverview<TraceOverviewResponse>(traceId, {
        limit: numberOption(options['limit']) ?? 200,
      });
      writeSuccess(runtime, {
        traceId,
        summary: summarizeTraceOverview(traceId, overview, numberOption(options['top']) ?? 5),
        overview,
      });
    }),
  );

  const exportCommand = traces
    .command('export')
    .description('Write a trace bundle for local investigation or coding agents.')
    .argument('<trace-id>', 'trace id')
    .option('--out <dir>', 'output directory')
    .option('--force', 'overwrite files if they already exist')
    .option('--overview-page-size <n>', 'span summary page size', parsePositiveInteger, 500)
    .option('--no-git-context', 'skip local git context capture');
  exportCommand.action((traceId: string, options: Record<string, unknown>) =>
    runApiAction(runtime, exportCommand, async (client) => {
      const spans = await fetchAllTraceSpans(client, traceId);
      const overview = await fetchCompleteTraceOverview(
        client,
        traceId,
        numberOption(options['overviewPageSize']) ?? 500,
      );
      const outDir = resolve(stringOption(options['out']) ?? `${safePathSegment(traceId)}-trace`);
      const force = options['force'] === true;
      await writeTraceBundle({
        traceId,
        outDir,
        force,
        spans,
        overview,
        includeGitContext: options['gitContext'] !== false,
      });
      writeSuccess(runtime, {
        traceId,
        output: outDir,
        files: ['manifest.json', 'trace.jsonl', 'spans.jsonl', 'overview.json', 'git_context.json'],
      });
    }),
  );

  const statsCommand = traces
    .command('stats')
    .description('Show aggregate trace statistics for the project.')
    .option('--query <text>', 'trace search text')
    .option('--search-type <types>', 'comma-separated search types')
    .option('--range <range>', 'relative or explicit trace range', '1h')
    .option('--level <levels>', 'comma-separated levels: ok,error,unknown');
  statsCommand.action((options: Record<string, unknown>) =>
    runApiAction(runtime, statsCommand, async (client) => {
      writeSuccess(
        runtime,
        await client.listTraceStats<unknown>({
          query: stringOption(options['query']),
          searchType: stringOption(options['searchType']),
          range: stringOption(options['range']) ?? '1h',
          level: stringOption(options['level']),
        }),
      );
    }),
  );

  const conversationsCommand = traces
    .command('conversations')
    .description('List observed conversations.')
    .option('--limit <n>', 'maximum conversations to return', parsePositiveInteger, 20)
    .option('--cursor <cursor>', 'pagination cursor')
    .option('--search <text>', 'conversation search text')
    .option('--user-id <id>', 'filter by observed user id')
    .option('--range <range>', 'relative or explicit trace range', '1h');
  conversationsCommand.action((options: Record<string, unknown>) =>
    runApiAction(runtime, conversationsCommand, async (client) => {
      writeSuccess(
        runtime,
        await client.listConversations<unknown>({
          limit: numberOption(options['limit']) ?? 20,
          cursor: stringOption(options['cursor']),
          search: stringOption(options['search']),
          userId: stringOption(options['userId']),
          range: stringOption(options['range']) ?? '1h',
        }),
      );
    }),
  );

  const conversationTracesCommand = traces
    .command('conversation-traces')
    .description('List traces captured for a conversation.')
    .argument('<conversation-id>', 'conversation id')
    .option('--limit <n>', 'maximum traces to return', parsePositiveInteger, 50)
    .option('--cursor <cursor>', 'pagination cursor');
  conversationTracesCommand.action((conversationId: string, options: Record<string, unknown>) =>
    runApiAction(runtime, conversationTracesCommand, async (client) => {
      writeSuccess(
        runtime,
        await client.listConversationTraces<unknown>(conversationId, {
          limit: numberOption(options['limit']) ?? 50,
          cursor: stringOption(options['cursor']),
        }),
      );
    }),
  );

  const usersCommand = traces
    .command('users')
    .description('List observed users.')
    .option('--limit <n>', 'maximum users to return', parsePositiveInteger, 20)
    .option('--cursor <cursor>', 'pagination cursor')
    .option('--search <text>', 'user search text')
    .option('--range <range>', 'relative or explicit trace range', '1h');
  usersCommand.action((options: Record<string, unknown>) =>
    runApiAction(runtime, usersCommand, async (client) => {
      writeSuccess(
        runtime,
        await client.listObservedUsers<unknown>({
          limit: numberOption(options['limit']) ?? 20,
          cursor: stringOption(options['cursor']),
          search: stringOption(options['search']),
          range: stringOption(options['range']) ?? '1h',
        }),
      );
    }),
  );

  const spanCommand = traces
    .command('span')
    .description('Fetch a single span by trace id and span id.')
    .argument('<trace-id>', 'trace id')
    .argument('<span-id>', 'span id');
  spanCommand.action((traceId: string, spanId: string) =>
    runApiAction(runtime, spanCommand, async (client) => {
      writeSuccess(runtime, await client.getSpan<unknown>(traceId, spanId));
    }),
  );

  program.addCommand(traces);
}

async function fetchAllTraceSpans(
  client: {
    listTraceSpans<T>(traceId: string, query?: Record<string, unknown>): Promise<T>;
  },
  traceId: string,
): Promise<Array<Record<string, unknown>>> {
  const spans: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await client.listTraceSpans<TraceSpansResponse>(traceId, {
      limit: 500,
      ...(cursor ? { cursor } : {}),
    });
    spans.push(...(page.spans ?? []));
    const next =
      typeof page.pagination?.nextCursor === 'string' ? page.pagination.nextCursor : null;
    if (!next) break;
    cursor = next;
  }
  return spans;
}

async function fetchCompleteTraceOverview(
  client: { getTraceOverview<T>(traceId: string, query: Record<string, unknown>): Promise<T> },
  traceId: string,
  pageSize: number,
): Promise<TraceOverviewResponse> {
  let cursor: string | undefined;
  const spanSummaries: Array<Record<string, unknown>> = [];
  let latest: TraceOverviewResponse = {};
  for (;;) {
    const page = await client.getTraceOverview<TraceOverviewResponse>(traceId, {
      limit: pageSize,
      cursor,
    });
    latest = page;
    spanSummaries.push(...(page.spanSummaries ?? []));
    const next = typeof page.nextSpanCursor === 'string' ? page.nextSpanCursor : null;
    if (!page.hasMoreSpans || !next) break;
    cursor = next;
  }
  return { ...latest, spanSummaries, hasMoreSpans: false, nextSpanCursor: null };
}

async function writeTraceBundle(input: {
  traceId: string;
  outDir: string;
  force: boolean;
  spans: Array<Record<string, unknown>>;
  overview: TraceOverviewResponse;
  includeGitContext: boolean;
}): Promise<void> {
  await mkdir(input.outDir, { recursive: true });
  const gitContext = input.includeGitContext ? await collectGitContext() : { skipped: true };
  const traceSummary = {
    traceId: input.traceId,
    summary: input.overview.summary ?? null,
    exportedAt: new Date().toISOString(),
  };
  const manifest = {
    schemaVersion: 1,
    traceId: input.traceId,
    generatedAt: traceSummary.exportedAt,
    files: {
      trace: 'trace.jsonl',
      spans: 'spans.jsonl',
      overview: 'overview.json',
      gitContext: 'git_context.json',
    },
    counts: {
      spans: input.spans.length,
      spanSummaries: input.overview.spanSummaries?.length ?? 0,
      totalSpanCount:
        input.overview.totalSpanCount ?? input.overview.spanSummaries?.length ?? input.spans.length,
    },
    truncated:
      input.overview.hasMoreSpans === true ||
      (input.overview.totalSpanCount ?? 0) > (input.overview.spanSummaries?.length ?? 0),
  };
  await writeBundleFile(
    input.outDir,
    'trace.jsonl',
    `${JSON.stringify(traceSummary)}\n`,
    input.force,
  );
  await writeBundleFile(
    input.outDir,
    'spans.jsonl',
    input.spans.map((span) => JSON.stringify(span)).join('\n') + '\n',
    input.force,
  );
  await writeBundleFile(
    input.outDir,
    'overview.json',
    `${JSON.stringify(input.overview, null, 2)}\n`,
    input.force,
  );
  await writeBundleFile(
    input.outDir,
    'git_context.json',
    `${JSON.stringify(gitContext, null, 2)}\n`,
    input.force,
  );
  await writeBundleFile(
    input.outDir,
    'manifest.json',
    `${JSON.stringify(manifest, null, 2)}\n`,
    input.force,
  );
}

async function writeBundleFile(
  outDir: string,
  name: string,
  content: string,
  force: boolean,
): Promise<void> {
  await writeFile(join(outDir, name), content, { flag: force ? 'w' : 'wx' });
}

async function collectGitContext(): Promise<Record<string, unknown>> {
  const [root, head, branch, status, remote] = await Promise.all([
    gitOutput(['rev-parse', '--show-toplevel']),
    gitOutput(['rev-parse', 'HEAD']),
    gitOutput(['branch', '--show-current']),
    gitOutput(['status', '--short']),
    gitOutput(['remote', 'get-url', 'origin']),
  ]);
  return {
    available: Boolean(root.ok),
    root: root.value,
    repo: root.value ? basename(root.value) : null,
    head: head.value,
    branch: branch.value,
    remote: remote.value,
    dirty: status.value ? status.value.split('\n').filter(Boolean) : [],
    errors: [root, head, branch, status, remote]
      .filter((item) => !item.ok)
      .map((item) => item.error),
  };
}

async function gitOutput(
  args: string[],
): Promise<{ ok: boolean; value: string | null; error?: string }> {
  const { spawn } = await import('node:child_process');
  return new Promise((resolveOutput) => {
    const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      resolveOutput({ ok: false, value: null, error: error.message });
    });
    child.on('close', (code) => {
      if (code === 0) resolveOutput({ ok: true, value: stdout.trim() || null });
      else resolveOutput({ ok: false, value: null, error: stderr.trim() || `git exited ${code}` });
    });
  });
}

function safePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'trace';
}

function summarizeTraceOverview(
  traceId: string,
  overview: TraceOverviewResponse,
  topCount: number,
) {
  const summary = overview.summary ?? {};
  const spanSummaries = overview.spanSummaries ?? [];
  const spansWithDuration = spanSummaries.map((span) => ({
    spanId: stringField(span, 'spanId') ?? '',
    name: stringField(span, 'name') ?? '',
    status: stringField(span, 'status') ?? 'UNSET',
    durationMs: spanDurationMs(span),
    providerName: stringField(span, 'providerName'),
    modelId: stringField(span, 'modelId'),
    spanType: stringField(span, 'spanType'),
    totalCostUsd: numberField(span, 'totalCostUsd'),
  }));
  const errorSpans = spansWithDuration.filter((span) => span.status === 'ERROR');
  const topSlowSpans = [...spansWithDuration]
    .sort((a, b) => (b.durationMs ?? -1) - (a.durationMs ?? -1))
    .slice(0, topCount);
  const tokenTotals = sumTokenFields(spanSummaries);
  const totalCostUsd =
    numberField(summary, 'totalCostUsd') ?? sumNumbers(spanSummaries, 'totalCostUsd');
  const errorSpanCount =
    numberField(summary, 'errorSpanCount') ?? (errorSpans.length > 0 ? errorSpans.length : 0);

  return {
    traceId,
    status: errorSpanCount > 0 ? 'ERROR' : 'OK',
    summary: {
      rootSpanName: stringField(summary, 'rootSpanName'),
      durationMs: numberField(summary, 'durationMs'),
      spanCount:
        numberField(summary, 'spanCount') ??
        numberField(overview, 'totalSpanCount') ??
        spanSummaries.length,
      errorSpanCount,
      totalCostUsd,
      providerName: stringField(summary, 'providerName'),
      modelId: stringField(summary, 'modelId'),
      userId: stringField(summary, 'userId'),
      conversationId: stringField(summary, 'conversationId'),
    },
    coverage: {
      fetchedSpanSummaries: spanSummaries.length,
      totalSpanCount: numberField(overview, 'totalSpanCount') ?? spanSummaries.length,
      truncated: overview.hasMoreSpans === true,
    },
    bottlenecks: topSlowSpans,
    errors: {
      count: errorSpanCount,
      spans: errorSpans.slice(0, topCount),
    },
    tokens: tokenTotals,
    providers: uniqueStrings(spanSummaries.map((span) => stringField(span, 'providerName'))),
    models: uniqueStrings(spanSummaries.map((span) => stringField(span, 'modelId'))),
    spanTypes: uniqueStrings(spanSummaries.map((span) => stringField(span, 'spanType'))),
  };
}

function spanDurationMs(span: Record<string, unknown>): number | null {
  const startMs = numberField(span, 'startMs');
  const endMs = numberField(span, 'endMs');
  if (startMs === null || endMs === null) return null;
  return Math.max(0, endMs - startMs);
}

function sumTokenFields(spans: Array<Record<string, unknown>>) {
  return {
    inputTokens: sumNumbers(spans, 'inputTokens'),
    outputTokens: sumNumbers(spans, 'outputTokens'),
    reasoningOutputTokens: sumNumbers(spans, 'reasoningOutputTokens'),
    cacheCreationInputTokens: sumNumbers(spans, 'cacheCreationInputTokens'),
    cacheReadInputTokens: sumNumbers(spans, 'cacheReadInputTokens'),
  };
}

function sumNumbers(records: Array<Record<string, unknown>>, field: string): number {
  return records.reduce((total, record) => total + (numberField(record, field) ?? 0), 0);
}

function uniqueStrings(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function stringField(record: unknown, field: string): string | null {
  if (!record || typeof record !== 'object') return null;
  const value = (record as Record<string, unknown>)[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberField(record: unknown, field: string): number | null {
  if (!record || typeof record !== 'object') return null;
  const value = (record as Record<string, unknown>)[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
