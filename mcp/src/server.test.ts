import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { FindingRow, ProvonClient, TraceOverviewRow, TraceSummaryRow } from './client.js';
import { createProvonMcpServer } from './server.js';

const traceRow: TraceSummaryRow = {
  trace_id: 'trc_1',
  root_span_name: 'checkout',
  started_at: 100,
  finished_at: 250,
  duration_ms: 150,
  span_count: 3,
  error_span_count: 1,
  status: 'error',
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
    userId: 'usr_1',
    conversationId: 'cnv_1',
  },
  spanSummaries: [],
};

const finding: FindingRow = {
  id: 'fnd_1',
  title: 'Missing verification',
  summary: 'Answered without checking the order.',
  severity: 'high',
  diagnosticScore: 0.9,
  diagnosticConfidence: 0.8,
  categoryKey: 'missing-verification',
  reviewStatus: 'unreviewed',
  resolutionStatus: 'unresolved',
  admissionSource: 'model',
  rootCauseSummary: 'No verification.',
  suggestedFix: 'Verify the order.',
  firstSeenAt: 100,
  lastSeenAt: 200,
  conversationOccurrences: [],
  evidence: [],
  metadata: {},
  createdAt: 100,
  updatedAt: 200,
};

const fakeClient: ProvonClient = {
  async searchTraces() {
    return [traceRow];
  },
  async getTrace(traceId) {
    return traceId === 'trc_1' ? overview : null;
  },
  async listFindings() {
    return [finding];
  },
  async getFinding(findingId) {
    return findingId === 'fnd_1' ? finding : null;
  },
};

const open: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

async function connect(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createProvonMcpServer(fakeClient);
  await server.connect(serverTransport);
  const client = new Client({ name: 'provon-test', version: '0.0.0' });
  await client.connect(clientTransport);
  open.push(server, client);
  return client;
}

describe('createProvonMcpServer', () => {
  it('advertises the four read-only tools', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'search_traces',
      'get_trace',
      'list_findings',
      'get_finding',
    ]);
  });

  it('returns compact trace summaries', async () => {
    const client = await connect();
    const result = await client.callTool({
      name: 'search_traces',
      arguments: { query: 'checkout' },
    });
    const structured = result.structuredContent as {
      traces: Array<{ traceId: string; status: string }>;
    };
    expect(result.isError).toBe(false);
    expect(structured.traces).toEqual([
      expect.objectContaining({ traceId: 'trc_1', status: 'error' }),
    ]);
  });

  it('returns a trace detail and a readable error for a missing trace', async () => {
    const client = await connect();
    const found = await client.callTool({
      name: 'get_trace',
      arguments: { trace_id: 'trc_1' },
    });
    expect(found.isError).toBe(false);

    const missing = await client.callTool({
      name: 'get_trace',
      arguments: { trace_id: 'trc_missing' },
    });
    expect(missing.isError).toBe(true);
    expect(missing.content).toEqual([
      expect.objectContaining({ type: 'text', text: 'Trace not found: trc_missing' }),
    ]);
  });

  it('returns Findings and a readable error for a missing Finding', async () => {
    const client = await connect();
    const list = await client.callTool({
      name: 'list_findings',
      arguments: { severities: ['high'] },
    });
    const structured = list.structuredContent as {
      findings: Array<{ id: string; score: number }>;
    };
    expect(structured.findings).toEqual([expect.objectContaining({ id: 'fnd_1', score: 0.9 })]);

    const missing = await client.callTool({
      name: 'get_finding',
      arguments: { finding_id: 'fnd_missing' },
    });
    expect(missing.isError).toBe(true);
  });
});
