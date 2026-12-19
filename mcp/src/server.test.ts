import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProvonApiError } from './client.js';
import type {
  ConversationSpanForestRow,
  ConversationTrajectoryPageRow,
  DiagnosticRuleRow,
  FindingRow,
  FindingStatsRow,
  GuardrailStatsRow,
  ObservedUserSummaryRow,
  ProjectSummaryRow,
  ProvonClient,
  TraceOverviewRow,
  TraceStatsRow,
  TraceSummaryRow,
} from './client.js';
import {
  PROVON_MCP_INSTRUCTIONS,
  createProvonMcpServer,
  type CreateProvonMcpServerOptions,
} from './server.js';

const traceRow: TraceSummaryRow = {
  trace_id: 'trc_1',
  root_span_name: 'checkout',
  started_at: 100,
  finished_at: 250,
  duration_ms: 150,
  span_count: 3,
  error_span_count: 1,
  status: 'ERROR',
  conversation_id: 'cnv_1',
  user_id: 'usr_1',
  models: ['gpt-5'],
  providers: ['openai'],
  total_tokens: 1200,
  total_cost_usd: 0.03,
  input_preview: 'input',
  output_preview: 'output',
};

const overview: TraceOverviewRow = {
  summary: {
    traceId: 'trc_1',
    rootSpanId: 'spn_root',
    rootSpanName: 'checkout',
    startMs: 100,
    endMs: 250,
    durationMs: 150,
    spanCount: 1,
    errorSpanCount: 0,
    totalCostUsd: 0.02,
    environment: 'production',
    modelId: 'gpt-5',
    providerName: 'openai',
    spanType: 'inference',
    userId: 'usr_1',
    conversationId: 'cnv_1',
  },
  spanSummaries: [],
  hasMoreSpans: true,
  nextSpanCursor: 'span-cursor',
  totalSpanCount: 9,
};

const finding: FindingRow = {
  id: 'fnd_1',
  title: 'Missing verification',
  summary: 'Answered without checking the order.',
  severity: 'high',
  diagnosticScore: 0.9,
  diagnosticConfidence: 0.8,
  categoryKey: 'missing-verification',
  categoryLabel: 'Missing verification',
  stage: 'verification',
  reviewStatus: 'unreviewed',
  resolutionStatus: 'unresolved',
  dismissalReason: null,
  admissionSource: 'model',
  rootCauseSummary: 'No verification.',
  suggestedFix: 'Verify the order.',
  firstSeenAt: 100,
  lastSeenAt: 200,
  conversationOccurrences: [],
  causalRelations: [],
  handoff: null,
  workItem: null,
  evidence: [],
  reviewHistory: [],
  metadata: {},
  createdAt: 100,
  updatedAt: 200,
  reviewedAt: null,
  resolvedAt: null,
  regressedAt: null,
};

const forest: ConversationSpanForestRow = {
  conversationId: 'cnv_1',
  traceGroups: [
    {
      traceId: 'trc_1',
      rootSpanId: 'spn_root',
      rootSpanName: 'checkout',
      startedAt: 100,
      turnNumber: 1,
    },
  ],
  spanSummaries: [],
  totalSpanCount: 0,
  expectedSpanCount: 0,
  spansTruncated: false,
  hasMoreTraces: false,
  nextCursor: null,
};

const stats: TraceStatsRow = {
  start_ms: 1,
  end_ms: 2,
  bucket_ms: 3,
  buckets: [],
  issue_counts: { all: 0, errors: 0, guardrails: 0 },
};

const rule: DiagnosticRuleRow = {
  id: 'rule_1',
  key: 'runtime-reliability',
  name: 'Runtime reliability',
  description: 'Detect interruptions.',
  status: 'enabled',
  categoryKeys: ['runtime-interruption'],
  configuration: { keywords: ['crash'], minDiagnosticConfidence: 0.25 },
};

const trajectory: ConversationTrajectoryPageRow = {
  turns: [
    {
      turn_number: 1,
      steps: [
        {
          step_number: 1,
          model_call: {
            trace_id: 'trc_1',
            span_id: 'spn_1',
            parent_span_id: null,
            operation_name: 'chat',
            status: 'OK',
            started_at: 100,
            finished_at: 200,
            latency_ms: 100,
            provider: 'openai',
            model_id: 'gpt-5',
            input_tokens: 5,
            output_tokens: 5,
            total_tokens: 10,
            total_cost_usd: 0.01,
          },
          content_ref: {
            currentSpan: { traceId: 'trc_1', spanId: 'spn_1' },
            previousSpan: null,
          },
          operations: [],
          input_messages: [{ role: 'user', byteSize: 10, preview: 'hi', toolCalls: [] }],
          output_messages: [{ role: 'assistant', byteSize: 12, preview: 'hello', toolCalls: [] }],
        },
      ],
    },
  ],
  traceGroups: [
    {
      traceId: 'trc_1',
      rootSpanId: 'spn_1',
      rootSpanName: 'checkout',
      startedAt: 100,
      turnNumber: 1,
    },
  ],
  spanSummaries: overview.spanSummaries,
  totalSpanCount: 1,
  spansTruncated: false,
  pagination: { limit: 20, nextCursor: null, prevCursor: null },
};

const observedUser: ObservedUserSummaryRow = {
  user_id: 'usr_1',
  user_hash: 'hash_1',
  first_seen_at: 100,
  last_seen_at: 200,
  trace_count: 2,
  conversation_count: 1,
  span_count: 3,
  error_span_count: 0,
  status: 'OK',
  environments: ['production'],
  models: ['gpt-5'],
  input_tokens: 5,
  output_tokens: 5,
  reasoning_output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  total_tokens: 10,
  total_cost_usd: 0.01,
  first_ingested_at: 100,
  last_ingested_at: 200,
  updated_at: 200,
};

const findingStats: FindingStatsRow = {
  startMs: 0,
  endMs: 1000,
  bucketMs: 100,
  buckets: [{ bucketStartMs: 0, findingCount: 2, highSeverityCount: 1 }],
};

const guardrailStats: GuardrailStatsRow = {
  range: { startMs: 0, endMs: 1000 },
  rules: [{ pluginId: 'provon.guard.pii', hitCount: 3, traceCount: 2 }],
};

const project: ProjectSummaryRow = {
  id: 'prj_1',
  slug: 'demo',
  name: 'Demo project',
  role: 'OWNER',
  activatedAt: 100,
};

function fakeClient() {
  return {
    searchTraces: vi.fn(async () => ({ traces: [traceRow], nextCursor: 'trace-cursor' })),
    getTrace: vi.fn(async (traceId: string) => (traceId === 'trc_1' ? overview : null)),
    getSpan: vi.fn(async (traceId: string, spanId: string) =>
      traceId === 'trc_1' && spanId === 'spn_1'
        ? { trace_id: 'trc_1', span_id: 'spn_1', input: 'x'.repeat(2000) }
        : null,
    ),
    getTraceStats: vi.fn(async () => stats),
    listConversations: vi.fn(async () => ({
      conversations: [
        {
          conversation_id: 'cnv_1',
          started_at: 100,
          finished_at: 200,
          duration_ms: 100,
          trace_count: 2,
          span_count: 3,
          error_span_count: 0,
          status: 'OK',
          primary_user_id: 'usr_1',
          user_ids: ['usr_1'],
          models: ['gpt-5'],
          total_tokens: 10,
          total_cost_usd: 0.01,
          input_preview: 'hello',
          output_preview: 'world',
        },
      ],
      nextCursor: null,
    })),
    getConversation: vi.fn(async (conversationId: string) =>
      conversationId === 'cnv_1' ? forest : { ...forest, traceGroups: [] },
    ),
    getConversationTrajectory: vi.fn(async (conversationId: string) =>
      conversationId === 'cnv_1' ? trajectory : { ...trajectory, turns: [], traceGroups: [] },
    ),
    getTrajectoryContent: vi.fn(async (refs) =>
      Object.fromEntries(
        refs.map((ref) => [
          `${ref.currentSpan.traceId}:${ref.currentSpan.spanId}`,
          {
            input_messages: [{ role: 'user', content: 'hello' }],
            output_messages: [{ role: 'assistant', content: 'world' }],
          },
        ]),
      ),
    ),
    getSpans: vi.fn(async (keys) =>
      keys.map((key) => ({
        traceId: key.traceId,
        spanId: key.spanId,
        span:
          key.traceId === 'trc_1' && key.spanId === 'spn_1'
            ? { trace_id: 'trc_1', span_id: 'spn_1', input: 'x'.repeat(2000) }
            : null,
      })),
    ),
    listObservedUsers: vi.fn(async () => ({ users: [observedUser], nextCursor: 'user-cursor' })),
    getObservedUser: vi.fn(async (userId: string) => (userId === 'usr_1' ? observedUser : null)),
    listFindings: vi.fn(async () => ({ findings: [finding], nextCursor: 'finding-cursor' })),
    getFinding: vi.fn(async (findingId: string) => (findingId === 'fnd_1' ? finding : null)),
    getFindingCounts: vi.fn(async () => ({
      byQueue: { all: 1, active: 1, resolved: 0, ignored: 0 },
      bySeverity: { high: 1 },
      byStage: {},
      byTracker: {},
    })),
    getFindingStats: vi.fn(async () => findingStats),
    getGuardrailStats: vi.fn(async () => guardrailStats),
    getProject: vi.fn(async () => project),
    updateFinding: vi.fn(async () => finding),
    createFindingHandoff: vi.fn(async () => finding),
    syncFindingWorkItem: vi.fn(async () => ({ outcome: 'updated', finding })),
    runConversationDiagnosis: vi.fn(async () => ({ enqueued: 1 })),
    requestRuleBackfill: vi.fn(async () => ({ enqueued: 2 })),
    listDiagnosticRules: vi.fn(async () => [rule]),
    getGuardrails: vi.fn(async () => ({
      schema: 'provon.guardrails/v1',
      mode: 'audit',
      parallelChecks: true,
      rules: [
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: { categories: ['email'] },
        },
        { rule: 'secret_leak', enabled: false, action: 'block' },
      ],
    })),
  } satisfies ProvonClient;
}

const open: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

async function connect(
  clientImpl: ProvonClient = fakeClient(),
  options: CreateProvonMcpServerOptions = {},
): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createProvonMcpServer(clientImpl, options);
  await server.connect(serverTransport);
  const client = new Client({ name: 'provon-test', version: '0.0.0' });
  await client.connect(clientTransport);
  open.push(server, client);
  return client;
}

describe('createProvonMcpServer', () => {
  it('advertises the read-only investigation tools with annotations and instructions', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'search_traces',
      'get_trace',
      'get_span',
      'get_trace_stats',
      'list_conversations',
      'get_conversation',
      'get_conversation_trajectory',
      'get_trajectory_content',
      'list_observed_users',
      'get_observed_user',
      'get_spans',
      'list_findings',
      'get_finding',
      'get_finding_counts',
      'get_finding_stats',
      'list_diagnostic_rules',
      'search_memories',
      'get_guardrails',
      'get_guardrail_stats',
      'get_project',
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((tool) => tool.name)).not.toContain('review_finding');
    expect(client.getInstructions()).toBe(PROVON_MCP_INSTRUCTIONS);
  });

  it('registers capability-gated write tools only when explicitly enabled', async () => {
    const clientImpl = fakeClient();
    const client = await connect(clientImpl, { writesEnabled: true });
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const writeNames = [
      'review_finding',
      'resolve_finding',
      'handoff_finding',
      'sync_finding_work_item',
      'run_conversation_diagnosis',
      'request_rule_backfill',
    ];
    expect(writeNames.every((name) => byName.has(name))).toBe(true);
    expect(byName.get('search_traces')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('review_finding')?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get('handoff_finding')?.annotations?.openWorldHint).toBe(true);

    const review = await client.callTool({
      name: 'review_finding',
      arguments: {
        finding_id: 'fnd_1',
        review_status: 'dismissed',
        dismissal_reason: 'duplicate',
      },
    });
    expect(review.isError).toBe(false);
    expect(clientImpl.updateFinding).toHaveBeenCalledWith('fnd_1', {
      reviewStatus: 'dismissed',
      dismissalReason: 'duplicate',
    });

    const invalidDismissal = await client.callTool({
      name: 'review_finding',
      arguments: { finding_id: 'fnd_1', review_status: 'dismissed' },
    });
    expect(invalidDismissal.isError).toBe(true);

    const resolved = await client.callTool({
      name: 'resolve_finding',
      arguments: { finding_id: 'fnd_1', resolution_status: 'resolved' },
    });
    expect(resolved.isError).toBe(false);
    expect(clientImpl.updateFinding).toHaveBeenLastCalledWith('fnd_1', {
      resolutionStatus: 'resolved',
    });

    const handoff = await client.callTool({
      name: 'handoff_finding',
      arguments: {
        finding_id: 'fnd_1',
        provider: 'github',
        destination: { owner: 'acme', repo: 'app' },
      },
    });
    expect(handoff.isError).toBe(false);
    expect(clientImpl.createFindingHandoff).toHaveBeenCalledWith('fnd_1', {
      provider: 'github',
      destination: { owner: 'acme', repo: 'app' },
    });

    const sync = await client.callTool({
      name: 'sync_finding_work_item',
      arguments: { finding_id: 'fnd_1', work_item_id: 'wi_1' },
    });
    expect(sync.isError).toBe(false);
    expect(clientImpl.syncFindingWorkItem).toHaveBeenCalledWith('fnd_1', 'wi_1');

    const run = await client.callTool({
      name: 'run_conversation_diagnosis',
      arguments: { conversation_id: 'cnv_1', last_activity_at: 100, trace_ids: ['trc_1'] },
    });
    expect(run.isError).toBe(false);
    expect(clientImpl.runConversationDiagnosis).toHaveBeenCalledWith({
      conversationId: 'cnv_1',
      lastActivityAt: 100,
      traceIds: ['trc_1'],
    });

    const backfill = await client.callTool({
      name: 'request_rule_backfill',
      arguments: {
        rule_id: 'rule_1',
        start_ms: 100,
        end_ms: 200,
        max_conversations: 10,
        idempotency_key: 'key-1',
      },
    });
    expect(backfill.isError).toBe(false);
    expect(clientImpl.requestRuleBackfill).toHaveBeenCalledWith(
      'rule_1',
      { startMs: 100, endMs: 200, maxConversations: 10 },
      'key-1',
    );
  });

  it('returns compact trace summaries with a pagination cursor and defaults to 7d', async () => {
    const clientImpl = fakeClient();
    const client = await connect(clientImpl);
    const result = await client.callTool({
      name: 'search_traces',
      arguments: { query: 'checkout' },
    });
    const structured = result.structuredContent as {
      traces: Array<{ traceId: string; status: string }>;
      nextCursor: string | null;
    };
    expect(result.isError).toBe(false);
    expect(structured.nextCursor).toBe('trace-cursor');
    expect(structured.traces).toEqual([
      expect.objectContaining({ traceId: 'trc_1', status: 'error' }),
    ]);
    expect(clientImpl.searchTraces).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'checkout', range: '7d', limit: 20 }),
    );
  });

  it('returns a trace detail with span pagination metadata', async () => {
    const client = await connect();
    const result = await client.callTool({
      name: 'get_trace',
      arguments: { trace_id: 'trc_1', cursor: 'span-cursor' },
    });
    const structured = result.structuredContent as {
      trace: { truncated: boolean; nextCursor: string | null; totalSpanCount: number };
    };
    expect(result.isError).toBe(false);
    expect(structured.trace).toMatchObject({
      truncated: true,
      nextCursor: 'span-cursor',
      totalSpanCount: 9,
    });
  });

  it('returns bounded full span content and a readable error for a missing span', async () => {
    const client = await connect();
    const found = await client.callTool({
      name: 'get_span',
      arguments: { trace_id: 'trc_1', span_id: 'spn_1', content_limit: 1000 },
    });
    const structured = found.structuredContent as {
      span: { input: string };
      truncated: boolean;
      contentLimit: number;
    };
    expect(found.isError).toBe(false);
    expect(structured.truncated).toBe(true);
    expect(structured.contentLimit).toBe(1000);
    expect(structured.span.input.endsWith('…[truncated 1000 chars]')).toBe(true);

    const missing = await client.callTool({
      name: 'get_span',
      arguments: { trace_id: 'trc_1', span_id: 'spn_missing' },
    });
    expect(missing.isError).toBe(true);
    expect(missing.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'Span not found: spn_missing' }),
    ]);
  });

  it('returns trace stats and conversations', async () => {
    const clientImpl = fakeClient();
    const client = await connect(clientImpl);
    const stats = await client.callTool({ name: 'get_trace_stats', arguments: {} });
    expect(stats.isError).toBe(false);

    const conversations = await client.callTool({
      name: 'list_conversations',
      arguments: { user_id: 'usr_1' },
    });
    const structured = conversations.structuredContent as {
      conversations: Array<{ conversationId: string; status: string }>;
    };
    expect(structured.conversations).toEqual([
      expect.objectContaining({ conversationId: 'cnv_1', status: 'ok' }),
    ]);

    const conversation = await client.callTool({
      name: 'get_conversation',
      arguments: { conversation_id: 'cnv_1', cursor: 'older-turns' },
    });
    expect(conversation.isError).toBe(false);
    expect(clientImpl.getConversation).toHaveBeenCalledWith('cnv_1', 50, 'older-turns');

    const missing = await client.callTool({
      name: 'get_conversation',
      arguments: { conversation_id: 'cnv_missing' },
    });
    expect(missing.isError).toBe(true);
  });

  it('passes Finding filters through and returns repair state with a cursor', async () => {
    const clientImpl = fakeClient();
    const client = await connect(clientImpl);

    const result = await client.callTool({
      name: 'list_findings',
      arguments: {
        severities: ['high'],
        queue: 'active',
        stages: ['verification'],
        min_score: 0.5,
        last_seen_after: 100,
      },
    });
    const structured = result.structuredContent as {
      findings: Array<{ id: string; stage: string; workItem: unknown }>;
      nextCursor: string | null;
    };

    expect(structured.nextCursor).toBe('finding-cursor');
    expect(structured.findings[0]).toMatchObject({ id: 'fnd_1', stage: 'verification' });
    expect(clientImpl.listFindings).toHaveBeenCalledWith({
      severities: ['high'],
      queue: 'active',
      stages: ['verification'],
      minScore: 0.5,
      lastSeenAfter: 100,
      limit: 20,
    });
  });

  it('returns a finding with evidence and a readable error for a missing finding', async () => {
    const client = await connect();
    const found = await client.callTool({
      name: 'get_finding',
      arguments: { finding_id: 'fnd_1' },
    });
    expect(found.isError).toBe(false);

    const missing = await client.callTool({
      name: 'get_finding',
      arguments: { finding_id: 'fnd_missing' },
    });
    expect(missing.isError).toBe(true);
  });

  it('returns Finding counts and the diagnostic rule catalog', async () => {
    const client = await connect();
    const counts = await client.callTool({ name: 'get_finding_counts', arguments: {} });
    expect(counts.isError).toBe(false);
    expect(counts.structuredContent).toMatchObject({
      counts: { byQueue: { active: 1 } },
    });

    const rules = await client.callTool({ name: 'list_diagnostic_rules', arguments: {} });
    const structured = rules.structuredContent as { rules: Array<{ key: string }> };
    expect(structured.rules).toEqual([expect.objectContaining({ key: 'runtime-reliability' })]);
  });

  it('returns a conversation trajectory and resolves step content', async () => {
    const client = await connect();
    const page = await client.callTool({
      name: 'get_conversation_trajectory',
      arguments: { conversation_id: 'cnv_1', limit: 10 },
    });
    expect(page.isError).toBe(false);
    const trajectoryContent = page.structuredContent as {
      trajectory: { turns: unknown[]; pagination: { nextCursor: string | null } };
    };
    expect(trajectoryContent.trajectory.turns).toHaveLength(1);
    expect(trajectoryContent.trajectory.pagination.nextCursor).toBeNull();

    const content = await client.callTool({
      name: 'get_trajectory_content',
      arguments: {
        steps: [{ trace_id: 'trc_1', span_id: 'spn_1' }],
        content_limit: 1000,
      },
    });
    expect(content.isError).toBe(false);
    const structured = content.structuredContent as {
      steps: Array<{ traceId: string; found: boolean; inputMessages: unknown[] | null }>;
      truncated: boolean;
      contentLimit: number;
    };
    expect(structured.steps[0]).toMatchObject({ traceId: 'trc_1', found: true });
    expect(structured.steps[0]?.inputMessages).toEqual([{ role: 'user', content: 'hello' }]);
    expect(structured.contentLimit).toBe(1000);
  });

  it('lists observed users and returns one observed user', async () => {
    const client = await connect();
    const users = await client.callTool({
      name: 'list_observed_users',
      arguments: { query: 'usr' },
    });
    expect(users.isError).toBe(false);
    const structured = users.structuredContent as {
      users: Array<{ userId: string; status: string }>;
      nextCursor: string | null;
    };
    expect(structured.users).toEqual([expect.objectContaining({ userId: 'usr_1', status: 'ok' })]);
    expect(structured.nextCursor).toBe('user-cursor');

    const user = await client.callTool({
      name: 'get_observed_user',
      arguments: { user_id: 'usr_1' },
    });
    expect(user.isError).toBe(false);

    const missing = await client.callTool({
      name: 'get_observed_user',
      arguments: { user_id: 'usr_missing' },
    });
    expect(missing.isError).toBe(true);
  });

  it('returns finding stats, guardrail stats, and project info', async () => {
    const client = await connect();
    const stats = await client.callTool({ name: 'get_finding_stats', arguments: {} });
    expect(stats.isError).toBe(false);
    expect(stats.structuredContent).toMatchObject({
      stats: { buckets: [{ findingCount: 2, highSeverityCount: 1 }] },
    });

    const guardrails = await client.callTool({
      name: 'get_guardrail_stats',
      arguments: { plugin_ids: ['provon.guard.pii'] },
    });
    expect(guardrails.isError).toBe(false);
    expect(guardrails.structuredContent).toMatchObject({
      stats: { rules: [{ pluginId: 'provon.guard.pii', hitCount: 3 }] },
    });

    const project = await client.callTool({ name: 'get_project', arguments: {} });
    expect(project.isError).toBe(false);
    expect(project.structuredContent).toEqual({
      project: { id: 'prj_1', slug: 'demo', name: 'Demo project', role: 'OWNER', activatedAt: 100 },
    });
  });

  it('reads several spans in one call and reports missing and truncated entries', async () => {
    const client = await connect();
    const result = await client.callTool({
      name: 'get_spans',
      arguments: {
        spans: [
          { trace_id: 'trc_1', span_id: 'spn_1' },
          { trace_id: 'trc_1', span_id: 'spn_missing' },
        ],
        content_limit: 1000,
      },
    });
    expect(result.isError).toBe(false);
    const structured = result.structuredContent as {
      spans: Array<{ spanId: string; found: boolean; truncated: boolean }>;
      truncated: boolean;
    };
    expect(structured.spans[0]).toMatchObject({ spanId: 'spn_1', found: true, truncated: true });
    expect(structured.spans[1]).toMatchObject({ spanId: 'spn_missing', found: false });
    expect(structured.truncated).toBe(true);
  });

  it('validates structured filters before calling the API', async () => {
    const clientImpl = fakeClient();
    const client = await connect(clientImpl);
    const filters = [
      { type: 'number', column: 'duration_ms', operator: '>', value: 1000 },
      {
        type: 'arrayOptions',
        column: 'guardrail_rules',
        operator: 'any of',
        value: ['provon.guard.pii'],
      },
    ];
    const result = await client.callTool({
      name: 'search_traces',
      arguments: { filters },
    });
    expect(result.isError).toBe(false);
    expect(clientImpl.searchTraces).toHaveBeenCalledWith(
      expect.objectContaining({ filters, range: '7d' }),
    );

    const invalid = await client.callTool({
      name: 'search_traces',
      arguments: {
        filters: [{ type: 'number', column: 'not_a_column', operator: '>', value: 1 }],
      },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.content).toEqual([
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('Unsupported filter column "not_a_column"'),
      }),
    ]);
  });

  it('includes rule and guardrail details only when requested', async () => {
    const client = await connect();
    const summary = await client.callTool({
      name: 'list_diagnostic_rules',
      arguments: {},
    });
    const summaryRules = summary.structuredContent as {
      rules: Array<{ configuration?: unknown }>;
    };
    expect(summaryRules.rules[0]?.configuration).toBeUndefined();

    const detailed = await client.callTool({
      name: 'list_diagnostic_rules',
      arguments: { include_details: true },
    });
    const detailedRules = detailed.structuredContent as {
      rules: Array<{ configuration?: unknown }>;
    };
    expect(detailedRules.rules[0]?.configuration).toEqual({
      keywords: ['crash'],
      minDiagnosticConfidence: 0.25,
    });

    const guardrails = await client.callTool({
      name: 'get_guardrails',
      arguments: { include_details: true },
    });
    const structured = guardrails.structuredContent as {
      guardrails: { rules: Array<{ rule: string; params?: unknown }> };
    };
    expect(structured.guardrails.rules[0]).toMatchObject({
      rule: 'pii',
      params: { categories: ['email'] },
    });
  });

  it('turns an oversized Provon response into an actionable error', async () => {
    const clientImpl = fakeClient();
    clientImpl.searchTraces.mockRejectedValueOnce(
      new ProvonApiError('trace response is too large', {
        status: 413,
        code: 'trace response is too large',
      }),
    );
    const client = await connect(clientImpl);
    const result = await client.callTool({ name: 'search_traces', arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('smaller span_limit'),
      }),
    ]);
  });

  it('returns the guardrail mode and enabled rule summary', async () => {
    const client = await connect();
    const result = await client.callTool({ name: 'get_guardrails', arguments: {} });
    const structured = result.structuredContent as {
      guardrails: {
        mode: string;
        parallelChecks: boolean | null;
        rules: Array<{ rule: string; enabled: boolean; action: string }>;
      };
    };
    expect(result.isError).toBe(false);
    expect(structured.guardrails).toEqual({
      mode: 'audit',
      parallelChecks: true,
      rules: [
        { rule: 'pii', enabled: true, action: 'transform' },
        { rule: 'secret_leak', enabled: false, action: 'block' },
      ],
    });
  });
});
