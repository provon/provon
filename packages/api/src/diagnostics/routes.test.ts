import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
  type DiagnosticRule,
  type DiagnosticRuleConfiguration,
} from '@provon/diagnostics/rules/definitions';
import type { Finding } from '@provon/diagnostics/findings/finding';
import type { FindingPage, FindingStore } from '@provon/diagnostics/findings/store';
import type { FindingWorkItem } from '@provon/diagnostics/work-items';
import type { FindingWorkItemStore } from '@provon/diagnostics/work-items';
import { type RequestContext } from '@provon/auth/request-context';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import {
  DiagnosticDiscoveryError,
  DiagnosticRuleNotFoundError,
  DiagnosticRuleValidationError,
  DiagnosisInsufficientCreditsError,
  type DiagnosticRuleService,
} from './diagnostic-rule-service.js';
import { FindingHandoffError, type FindingHandoffService } from '@provon/diagnostics/work-items';
import type { FindingWorkItemSyncService } from '@provon/diagnostics/work-items';
import { createDiagnosticsRoutes } from './routes.js';
import { toFindingListItemView, toFindingView } from '@provon/diagnostics/findings/views';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

const DEFAULT_PROJECT_API_PATH = `/v1/projects/${TEST_PROJECT_ID}`;

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'fnd-1',
    title: 'Recurring timeout errors',
    summary: null,
    evidenceRefs: [],
    confidence: 0.9,
    rootCauseSummary: null,
    suggestedFix: null,
    metadata: {},
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    createdAt: 1,
    updatedAt: 1,
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    score: 0.82,
    firstSeenAt: 1,
    lastSeenAt: 1,
    conversationOccurrences: [],
    diagnosticAnchor: null,
    evidenceWindow: { startMs: 1, endMs: 2 },
    analysisRevision: 'revision-1',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: 2,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
    ...overrides,
  };
}

function findingPage(items: Finding[], nextCursor: FindingPage['nextCursor'] = null): FindingPage {
  return { items, limit: 100, nextCursor };
}

function sampleRule(): DiagnosticRule {
  const definition = BUILTIN_DIAGNOSTIC_RULES[0]!;
  const ruleId = hashBuiltinDiagnosticRuleId(TEST_PROJECT_ID, definition.key);
  return {
    id: ruleId,
    key: definition.key,
    name: definition.name,
    description: definition.description,
    status: 'enabled',
    categoryKeys: definition.categoryKeys,
    configuration: definition.defaultConfiguration,
  };
}

describe('createDiagnosticsRoutes', () => {
  it('lists findings for a project', async () => {
    const listFindings = vi.fn(async () => findingPage([sampleFinding()]));
    const app = createRoutes({ listFindings });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings`);

    expect(response.status).toBe(200);
    expect(listFindings).toHaveBeenCalledWith(TEST_PROJECT_ID, {});
    const payload = (await response.json()) as { findings: Record<string, unknown>[] };
    expect(payload).toEqual({
      findings: [{ ...toFindingListItemView(sampleFinding()), handoff: null, workItem: null }],
      pagination: { limit: 100, nextCursor: null },
    });
    expect(payload.findings[0]).not.toHaveProperty('evidence');
    expect(payload.findings[0]).not.toHaveProperty('metadata');
    expect(payload.findings[0]).not.toHaveProperty('diagnosticAnchor');
  });

  it('enriches a single finding with causal relations and review history', async () => {
    const finding = sampleFinding({ id: 'fnd-root' });
    const causalRelations = [
      {
        conversationId: 'conv-1',
        analysisRevision: 'revision-1',
        rootFindingId: 'fnd-root',
        symptomFindingId: 'fnd-symptom',
        rootObservationFingerprint: 'observation-root',
        symptomObservationFingerprint: 'observation-symptom',
        confidence: 0.9,
      },
    ];
    const reviewHistory = [
      {
        id: 'rh-1',
        findingId: 'fnd-root',
        reviewStatus: 'dismissed' as const,
        dismissalReason: 'false_positive' as const,
        note: null,
        reviewedAt: 100,
      },
    ];
    const app = createRoutes({
      getFinding: vi.fn(async () => finding),
      listCurrentCausalRelations: vi.fn(async () => causalRelations),
      getReviewHistory: vi.fn(async () => reviewHistory),
    });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-root`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    await expect(response.json()).resolves.toMatchObject({
      id: 'fnd-root',
      observationRole: 'root',
      causalRelations,
      reviewHistory,
      workItem: null,
    });
  });

  it('returns bucketed finding volume stats for the range', async () => {
    const getFindingStats = vi.fn(async () => ({
      start_ms: 0,
      end_ms: 1,
      bucket_ms: 15 * 60_000,
      buckets: [],
    }));
    const getFinding = vi.fn(async () => null);
    const app = createRoutes({ getFindingStats, getFinding });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/stats?range=6h&queue=active&search=timeout&severity=high,bogus,medium&stage=runtime`,
    );

    expect(response.status).toBe(200);
    expect(getFinding).not.toHaveBeenCalled();
    expect(getFindingStats).toHaveBeenCalledTimes(1);
    const [projectId, options] = getFindingStats.mock.calls[0]!;
    expect(projectId).toBe(TEST_PROJECT_ID);
    expect(options).toMatchObject({
      queue: 'active',
      searchText: 'timeout',
      severities: ['high', 'medium'],
      stages: ['runtime'],
    });
    expect(options.bucketMs).toBe(15 * 60_000);
    expect(options.range.endMs - options.range.startMs).toBe(6 * 60 * 60_000);
    await expect(response.json()).resolves.toEqual({
      start_ms: 0,
      end_ms: 1,
      bucket_ms: 15 * 60_000,
      buckets: [],
    });
  });

  it('passes minConfidence through to the findings list store', async () => {
    const listFindings = vi.fn(async () => findingPage([sampleFinding()]));
    const app = createRoutes({ listFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?minConfidence=0.5`,
    );

    expect(response.status).toBe(200);
    expect(listFindings).toHaveBeenCalledWith(TEST_PROJECT_ID, { minConfidence: 0.5 });
  });

  it('rejects an out-of-range minConfidence filter', async () => {
    const listFindings = vi.fn();
    const app = createRoutes({ listFindings });

    const tooHigh = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?minConfidence=1.5`,
    );
    const notANumber = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?minConfidence=abc`,
    );

    expect(tooHigh.status).toBe(400);
    expect(notANumber.status).toBe(400);
    expect(listFindings).not.toHaveBeenCalled();
  });

  it('joins primary work items onto findings', async () => {
    const finding = sampleFinding();
    const workItem = sampleWorkItem();
    const app = createRoutes(
      { listFindings: vi.fn(async () => findingPage([finding])) },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { listPrimaryForFindingIds: vi.fn(async () => [workItem]) },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings`);

    await expect(response.json()).resolves.toEqual({
      findings: [
        {
          ...toFindingListItemView(finding),
          handoff: null,
          workItem,
        },
      ],
      pagination: { limit: 100, nextCursor: null },
    });
  });

  it('loads primary work items by finding id without scanning all work items', async () => {
    const finding = sampleFinding({ id: 'fnd-old' });
    const workItem = sampleWorkItem({ findingId: 'fnd-old' });
    const listPrimaryForFindingIds = vi.fn(async () => [workItem]);
    const app = createRoutes(
      { listFindings: vi.fn(async () => findingPage([finding])) },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { listPrimaryForFindingIds },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings`);

    await expect(response.json()).resolves.toMatchObject({
      findings: [{ id: 'fnd-old', workItem: { id: 'fwi-1' } }],
    });
    expect(listPrimaryForFindingIds).toHaveBeenCalledWith(TEST_PROJECT_ID, ['fnd-old']);
  });

  it('passes server-side queue, search, severity, stage, and tracker filters to the store', async () => {
    const listFindings = vi.fn(async () => findingPage([sampleFinding()]));
    const app = createRoutes({ listFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?queue=active&search=timeout&severity=high,medium&stage=runtime,final-answer&tracker=github,none`,
    );

    expect(response.status).toBe(200);
    expect(listFindings).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      queue: 'active',
      searchText: 'timeout',
      severities: ['high', 'medium'],
      stages: ['runtime', 'final-answer'],
      trackers: ['github', 'none'],
    });
  });

  it('rejects an unknown tracker filter', async () => {
    const listFindings = vi.fn();
    const app = createRoutes({ listFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?tracker=asana`,
    );

    expect(response.status).toBe(400);
    expect(listFindings).not.toHaveBeenCalled();
  });

  it('returns authoritative finding filter counts', async () => {
    const counts = {
      byQueue: { all: 4, active: 2, resolved: 1, ignored: 1 },
      bySeverity: { high: 3, medium: 1 },
      byStage: { runtime: 2, 'final-answer': 2 },
      byTracker: { github: { total: 1, inProgress: 1, toVerify: 0, failing: 0 } },
    };
    const getFindingFilterCounts = vi.fn(async () => counts);
    const app = createRoutes({ getFindingFilterCounts });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/counts?search=timeout&severity=high`,
    );

    expect(response.status).toBe(200);
    expect(getFindingFilterCounts).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      searchText: 'timeout',
      severities: ['high'],
    });
    await expect(response.json()).resolves.toEqual(counts);
  });

  it('filters findings by their last seen window', async () => {
    const listFindings = vi.fn(async () => findingPage([sampleFinding()]));
    const app = createRoutes({ listFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?lastSeenAfter=1000&lastSeenBefore=2000`,
    );

    expect(response.status).toBe(200);
    expect(listFindings).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      lastSeenAfter: 1000,
      lastSeenBefore: 2000,
    });
  });

  it('rejects an inverted finding detection window', async () => {
    const listFindings = vi.fn();
    const app = createRoutes({ listFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?lastSeenAfter=2000&lastSeenBefore=1000`,
    );

    expect(response.status).toBe(400);
    expect(listFindings).not.toHaveBeenCalled();
  });

  it('updates a finding review status', async () => {
    const updated = sampleFinding({ reviewStatus: 'confirmed' });
    const updateFinding = vi.fn(async () => updated);
    const app = createRoutes({ updateFinding });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewStatus: 'confirmed' }),
    });

    expect(response.status).toBe(200);
    expect(updateFinding).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', {
      reviewStatus: 'confirmed',
    });
  });

  it('requires a structured reason when dismissing a finding', async () => {
    const updateFinding = vi.fn();
    const app = createRoutes({ updateFinding });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewStatus: 'dismissed' }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_DISMISSAL_REASON' },
    });
    expect(updateFinding).not.toHaveBeenCalled();
  });

  it('prevents dismissing a finding with an active work item', async () => {
    const updateFinding = vi.fn();
    const app = createRoutes(
      { updateFinding },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { getPrimaryForFinding: vi.fn(async () => sampleWorkItem()) },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewStatus: 'dismissed', dismissalReason: 'false_positive' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'ACTIVE_WORK_ITEM' },
    });
    expect(updateFinding).not.toHaveBeenCalled();
  });

  it('allows dismissing a finding with a canceled work item', async () => {
    const updated = sampleFinding({ reviewStatus: 'dismissed' });
    const updateFinding = vi.fn(async () => updated);
    const app = createRoutes(
      { updateFinding },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { getPrimaryForFinding: vi.fn(async () => sampleWorkItem({ status: 'canceled' })) },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewStatus: 'dismissed', dismissalReason: 'false_positive' }),
    });

    expect(response.status).toBe(200);
    expect(updateFinding).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', {
      reviewStatus: 'dismissed',
      dismissalReason: 'false_positive',
      resolutionStatus: 'unresolved',
      resolvedAt: null,
    });
  });

  it('allows resolving a finding without a work item', async () => {
    const updated = sampleFinding({ resolutionStatus: 'resolved', resolvedAt: 200 });
    const updateFinding = vi.fn(async () => updated);
    const app = createRoutes({ updateFinding });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolutionStatus: 'resolved' }),
    });

    expect(response.status).toBe(200);
    expect(updateFinding).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      'fnd-1',
      expect.objectContaining({
        reviewStatus: 'confirmed',
        resolutionStatus: 'resolved',
        resolvedAt: expect.any(Number),
      }),
    );
  });

  it('allows manual verification only after the work item is done', async () => {
    const updated = sampleFinding({
      reviewStatus: 'confirmed',
      resolutionStatus: 'resolved',
      resolvedAt: 200,
    });
    const updateFinding = vi.fn(async () => updated);
    const app = createRoutes(
      { updateFinding },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { getPrimaryForFinding: vi.fn(async () => sampleWorkItem({ status: 'done' })) },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolutionStatus: 'resolved' }),
    });

    expect(response.status).toBe(200);
    expect(updateFinding).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      'fnd-1',
      expect.objectContaining({
        resolutionStatus: 'resolved',
        resolvedAt: expect.any(Number),
      }),
    );
  });

  it('prevents resolving a finding while its work item is still open', async () => {
    const updateFinding = vi.fn();
    const app = createRoutes(
      { updateFinding },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { getPrimaryForFinding: vi.fn(async () => sampleWorkItem({ status: 'doing' })) },
    );

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolutionStatus: 'resolved' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'WORK_ITEM_NOT_DONE' },
    });
    expect(updateFinding).not.toHaveBeenCalled();
  });

  it('fetches a single diagnostic rule', async () => {
    const rule = sampleRule();
    const getRule = vi.fn(async () => rule);
    const app = createRoutes({}, { getRule });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/${encodeURIComponent(rule.id)}`,
    );

    expect(response.status).toBe(200);
    expect(getRule).toHaveBeenCalledWith(TEST_PROJECT_ID, rule.id);
    await expect(response.json()).resolves.toEqual(rule);
  });

  it('returns 404 when a diagnostic rule is not found', async () => {
    const getRule = vi.fn(async () => null);
    const app = createRoutes({}, { getRule });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-missing`,
    );

    expect(response.status).toBe(404);
  });

  it('lists work items for a finding', async () => {
    const workItem = sampleWorkItem();
    const app = createRoutes(
      { getFinding: vi.fn(async () => sampleFinding()) },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { listForFinding: vi.fn(async () => [workItem]) },
    );

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items`,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ workItems: [workItem] });
  });

  it('returns 404 when listing work items for a missing finding', async () => {
    const app = createRoutes({});

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-missing/work-items`,
    );

    expect(response.status).toBe(404);
  });

  it('fetches a single finding work item', async () => {
    const workItem = sampleWorkItem();
    const app = createRoutes(
      {},
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { get: vi.fn(async () => workItem) },
    );

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items/fwi-1`,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ workItem });
  });

  it('returns 404 when a work item does not belong to the finding', async () => {
    const workItem = sampleWorkItem({ findingId: 'fnd-other' });
    const app = createRoutes(
      {},
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { get: vi.fn(async () => workItem) },
    );

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items/fwi-1`,
    );

    expect(response.status).toBe(404);
  });

  it('lists the fixed diagnostic rule catalog', async () => {
    const listRules = vi.fn(async () => [sampleRule()]);
    const app = createRoutes({}, { listRules });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules`);

    expect(response.status).toBe(200);
    expect(listRules).toHaveBeenCalledWith(TEST_PROJECT_ID);
    await expect(response.json()).resolves.toEqual({ rules: [sampleRule()] });
  });

  it('does not expose a custom rule creation endpoint', async () => {
    const app = createRoutes({}, {});
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Custom rule' }),
    });
    expect(response.status).toBe(404);
  });

  it('does not expose the legacy diagnostic rule PATCH endpoint', async () => {
    const updateRuleConfiguration = vi.fn();
    const setRuleEnabled = vi.fn();
    const app = createRoutes({}, { updateRuleConfiguration, setRuleEnabled });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        configuration: sampleValidConfiguration(),
      }),
    });

    expect(response.status).toBe(404);
    expect(updateRuleConfiguration).not.toHaveBeenCalled();
    expect(setRuleEnabled).not.toHaveBeenCalled();
  });

  it('queues enabled rules for one conversation on demand', async () => {
    const enqueueOnDemandRuns = vi.fn(async () => ({ enabledRules: 5, runsCreated: 5 }));
    const app = createRoutes({}, { enqueueOnDemandRuns });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conv-1',
        lastActivityAt: 2000,
        traceIds: ['trace-1'],
      }),
    });

    expect(response.status).toBe(202);
    expect(enqueueOnDemandRuns).toHaveBeenCalledWith(TEST_PROJECT_ID, {
      conversationId: 'conv-1',
      lastActivityAt: 2000,
      traceIds: ['trace-1'],
    });
  });

  it('maps insufficient diagnosis credits to HTTP 402 before queueing an on-demand run', async () => {
    const enqueueOnDemandRuns = vi.fn(async () => {
      throw new DiagnosisInsufficientCreditsError();
    });
    const app = createRoutes({}, { enqueueOnDemandRuns });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: 'conv-1',
        lastActivityAt: 2000,
        traceIds: ['trace-1'],
      }),
    });

    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DIAGNOSIS_INSUFFICIENT_CREDITS' },
    });
  });

  it('maps an unknown conversation to HTTP 404 before queueing an on-demand run', async () => {
    const enqueueOnDemandRuns = vi.fn(async () => {
      throw new DiagnosticDiscoveryError('conversation_not_found', 'No traces were found.');
    });
    const app = createRoutes({}, { enqueueOnDemandRuns });

    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: 'missing', lastActivityAt: 2000 }),
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DISCOVERY_CONVERSATION_NOT_FOUND' },
    });
  });

  it('submits latest conversation diagnostics and returns 202 with a queryable revision', async () => {
    const submission = {
      conversationId: 'conv-1',
      runId: 'run-1',
      revision: 'revision-1',
      enabledRules: 1,
      runsCreated: 1,
    };
    const discoverLatestFindings = vi.fn(async () => submission);
    const app = createRoutes({}, { discoverLatestFindings });
    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/discover`,
      { method: 'POST' },
    );
    expect(response.status).toBe(202);
    expect(discoverLatestFindings).toHaveBeenCalledWith(TEST_PROJECT_ID);
    expect(await response.json()).toEqual(submission);
  });

  it('queries only the authorized project and exact conversation/revision', async () => {
    const getRun = vi.fn(async () => ({
      conversationId: 'conv-1',
      runId: 'run-1',
      revision: 'r1',
      status: 'completed',
      findings: [sampleFinding()],
      outcome: 'findings_found',
      diagnostics: {},
      error: null,
    }));
    const app = createRoutes({}, { getRun });
    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs/conv-1?revision=r1`,
    );
    expect(response.status).toBe(200);
    expect(getRun).toHaveBeenCalledExactlyOnceWith(TEST_PROJECT_ID, 'conv-1', 'r1');
    expect(await response.json()).toMatchObject({
      status: 'completed',
      findings: [toFindingView(sampleFinding())],
    });
  });

  it('maps insufficient diagnosis credits to HTTP 402 before discovery submission', async () => {
    const discoverLatestFindings = vi.fn(async () => {
      throw new DiagnosisInsufficientCreditsError();
    });
    const app = createRoutes({}, { discoverLatestFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/discover`,
      { method: 'POST' },
    );

    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DIAGNOSIS_INSUFFICIENT_CREDITS' },
    });
  });

  it('reports when discovery cannot find a conversation', async () => {
    const discoverLatestFindings = vi.fn(async () => {
      throw new DiagnosticDiscoveryError('conversation_not_found', 'Run your agent once.');
    });
    const app = createRoutes({}, { discoverLatestFindings });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/discover`,
      {
        method: 'POST',
      },
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DISCOVERY_CONVERSATION_NOT_FOUND' },
    });
  });

  it('rejects on-demand runs without a valid activity timestamp', async () => {
    const enqueueOnDemandRuns = vi.fn();
    const app = createRoutes({}, { enqueueOnDemandRuns });
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv-1' }),
    });

    expect(response.status).toBe(400);
    expect(enqueueOnDemandRuns).not.toHaveBeenCalled();
  });

  it('accepts a diagnostic backfill without scanning it in the request', async () => {
    const enqueueBackfill = vi.fn(async () => ({
      backfillRequestId: 'backfill-1',
      scheduled: true,
      maxConversations: 10_000,
    }));
    const app = createRoutes({}, { enqueueBackfill });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1/backfill-requests`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'request-1',
        },
        body: JSON.stringify({
          startMs: 100,
          endMs: 200,
          maxConversations: 10_000,
        }),
      },
    );

    expect(response.status).toBe(202);
    expect(enqueueBackfill).toHaveBeenCalledWith(TEST_PROJECT_ID, 'rule-1', {
      startMs: 100,
      endMs: 200,
      maxConversations: 10_000,
      idempotencyKey: 'request-1',
    });
    await expect(response.json()).resolves.toEqual({
      backfillRequestId: 'backfill-1',
      scheduled: true,
      maxConversations: 10_000,
    });
  });

  it('does not expose removed rule run history endpoints', async () => {
    const app = createRoutes({}, {});
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1/runs`);

    expect(response.status).toBe(404);
  });

  it('requires diagnostics write capability for discovery and keeps the legacy rule PATCH removed', async () => {
    const setRuleEnabled = vi.fn();
    const discoverLatestFindings = vi.fn();
    const app = createRoutes(
      {},
      { setRuleEnabled, discoverLatestFindings },
      undefined,
      apiKeyResolver(['diagnostics:read']),
    );

    const ruleResponse = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const discoveryResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/discover`,
      {
        method: 'POST',
      },
    );

    expect(ruleResponse.status).toBe(404);
    expect(discoveryResponse.status).toBe(403);
    expect(setRuleEnabled).not.toHaveBeenCalled();
    expect(discoverLatestFindings).not.toHaveBeenCalled();
  });

  it('returns 503 when the rule service is unavailable', async () => {
    const app = createRoutes({});
    const response = await app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/rules`);
    expect(response.status).toBe(503);
  });

  it('creates a provider work item through the configured service', async () => {
    const handedOff = sampleFinding({ reviewStatus: 'confirmed' });
    const start = vi.fn(async () => sampleWorkItem({ provider: 'linear' }));
    const app = createRoutes({ getFinding: vi.fn(async () => handedOff) }, undefined, {
      start,
    } as unknown as FindingHandoffService);

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'linear', destination: { teamId: 'team-1' } }),
      },
    );

    expect(response.status).toBe(201);
    expect(start).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', {
      provider: 'linear',
      destination: { teamId: 'team-1' },
    });
  });

  it('maps work item conflicts', async () => {
    const start = vi.fn(async () => {
      throw new FindingHandoffError('already', 'HANDOFF_ALREADY_EXISTS');
    });
    const app = createRoutes({}, undefined, {
      start,
    } as unknown as FindingHandoffService);
    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'jira' }),
      },
    );
    expect(response.status).toBe(409);
  });

  it('maps concurrent work item commits to an explicit conflict', async () => {
    const start = vi.fn(async () => {
      throw new FindingHandoffError('in progress', 'HANDOFF_IN_PROGRESS');
    });
    const app = createRoutes({}, undefined, {
      start,
    } as unknown as FindingHandoffService);
    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'gitlab' }),
      },
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'HANDOFF_IN_PROGRESS' },
    });
  });

  it('retries, replaces, and abandons the current work item', async () => {
    const finding = sampleFinding({ reviewStatus: 'confirmed' });
    const retry = vi.fn(async () => sampleWorkItem({ status: 'todo' }));
    const replace = vi.fn(async () => sampleWorkItem({ id: 'fwi-2', provider: 'jira' }));
    const abandon = vi.fn(async () => sampleWorkItem({ isPrimary: false }));
    const service = { retry, replace, abandon } as unknown as FindingHandoffService;
    const app = createRoutes(
      { getFinding: vi.fn(async () => finding) },
      undefined,
      service,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { getPrimaryForFinding: vi.fn(async () => null) },
    );

    const retryResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs/fh-1/retry`,
      { method: 'POST' },
    );
    const replaceResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items/fwi-1/replacements`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'jira' }),
      },
    );
    const abandonResponse = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs/fh-1/abandon`,
      { method: 'POST' },
    );

    expect(retryResponse.status).toBe(200);
    expect(replaceResponse.status).toBe(201);
    expect(abandonResponse.status).toBe(200);
    expect(retry).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', 'fh-1');
    expect(replace).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', 'fwi-1', {
      provider: 'jira',
      destination: {},
    });
    expect(abandon).toHaveBeenCalledWith(TEST_PROJECT_ID, 'fnd-1', 'fh-1');
  });

  it('returns an explicit work item sync outcome', async () => {
    const finding = sampleFinding({ reviewStatus: 'confirmed' });
    const current = sampleWorkItem();
    const syncOne = vi.fn(async () => 'failed' as const);
    const app = createRoutes(
      { getFinding: vi.fn(async () => finding) },
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      {
        get: vi.fn(async () => current),
        getPrimaryForFinding: vi.fn(async () => current),
      },
      { syncOne } as Pick<FindingWorkItemSyncService, 'syncOne'>,
    );

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items/fwi-1/sync`,
      { method: 'POST' },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      outcome: 'failed',
      finding: { id: 'fnd-1', workItem: { id: 'fwi-1' } },
    });
  });

  it('rejects invalid finding list filters', async () => {
    const listFindings = vi.fn();
    const app = createRoutes({ listFindings });

    const cases = [
      { query: 'reviewStatus=unknown', expected: 400 },
      { query: 'resolutionStatus=closed', expected: 400 },
      { query: 'severity=critical2', expected: 400 },
      { query: 'minDiagnosticScore=1.5', expected: 400 },
      { query: 'minDiagnosticScore=abc', expected: 400 },
      { query: 'lastSeenAfter=-1', expected: 400 },
      { query: 'lastSeenBefore=not-a-number', expected: 400 },
      { query: 'lastSeenAfter=1000&lastSeenBefore=1000', expected: 400 },
      { query: 'limit=0', expected: 400 },
      { query: 'limit=501', expected: 400 },
      { query: 'cursor=invalid', expected: 400 },
    ];

    for (const { query } of cases) {
      const response = await app.request(
        `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings?${query}`,
      );
      expect(response.status).toBe(400);
    }
    expect(listFindings).not.toHaveBeenCalled();
  });

  it('returns 404 for the removed rule PATCH even when the rule is missing', async () => {
    const updateRuleConfiguration = vi.fn(async () => {
      throw new DiagnosticRuleNotFoundError();
    });
    const setRuleEnabled = vi.fn(async () => {
      throw new DiagnosticRuleValidationError('invalid config');
    });
    const app = createRoutes({}, { updateRuleConfiguration, setRuleEnabled });

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-missing`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ configuration: sampleValidConfiguration() }),
      },
    );

    expect(response.status).toBe(404);
    expect(updateRuleConfiguration).not.toHaveBeenCalled();
    expect(setRuleEnabled).not.toHaveBeenCalled();
  });

  it('does not expose diagnostic analysis history', async () => {
    const app = createRoutes({});
    const [runs, backfillRequests] = await Promise.all([
      app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`),
      app.request(`${DEFAULT_PROJECT_API_PATH}/diagnostics/backfill-requests`),
    ]);

    expect(runs.status).toBe(404);
    expect(backfillRequests.status).toBe(404);
  });

  it('validates on-demand rule run payloads', async () => {
    const enqueueOnDemandRuns = vi.fn();
    const app = createRoutes({}, { enqueueOnDemandRuns });

    const missingConversation = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lastActivityAt: 1000 }),
      },
    );
    const invalidTimestamp = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversationId: 'conv-1', lastActivityAt: NaN }),
      },
    );
    const invalidTraceIds = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/analysis-runs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: 'conv-1',
          lastActivityAt: 1000,
          traceIds: [1, 2],
        }),
      },
    );

    expect(missingConversation.status).toBe(400);
    expect(invalidTimestamp.status).toBe(400);
    expect(invalidTraceIds.status).toBe(400);
    expect(enqueueOnDemandRuns).not.toHaveBeenCalled();
  });

  it('validates diagnostic backfill windows', async () => {
    const enqueueBackfill = vi.fn();
    const app = createRoutes({}, { enqueueBackfill });

    const inverted = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1/backfill-requests`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startMs: 200, endMs: 100 }),
      },
    );
    const zeroMax = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/rule-1/backfill-requests`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startMs: 100, endMs: 200, maxConversations: 0 }),
      },
    );

    expect(inverted.status).toBe(400);
    expect(zeroMax.status).toBe(400);
    expect(enqueueBackfill).not.toHaveBeenCalled();
  });

  it('returns 503 when finding work item services are unavailable', async () => {
    const app = createRoutes({});
    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'github' }),
      },
    );

    expect(response.status).toBe(503);
  });

  it('rejects work item commands with an invalid provider or destination', async () => {
    const app = createRoutes({ getFinding: vi.fn(async () => sampleFinding()) }, undefined, {
      start: vi.fn(),
    } as unknown as FindingHandoffService);

    const invalidProvider = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'azure' }),
      },
    );
    const invalidDestination = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'github', destination: 'acme/app' }),
      },
    );

    expect(invalidProvider.status).toBe(400);
    expect(invalidDestination.status).toBe(400);
  });

  it('maps provider unavailability and unknown work item errors', async () => {
    const start = vi.fn(async () => {
      throw new FindingHandoffError('provider down', 'PROVIDER_UNAVAILABLE');
    });
    const app = createRoutes({}, undefined, {
      start,
    } as unknown as FindingHandoffService);

    const unavailable = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'github' }),
      },
    );

    expect(unavailable.status).toBe(503);
    await expect(unavailable.json()).resolves.toMatchObject({
      error: { code: 'HANDOFF_PROVIDER_UNAVAILABLE' },
    });
  });

  it('maps unknown finding work item errors to a generic failure response', async () => {
    const start = vi.fn(async () => {
      throw new FindingHandoffError('unexpected', 'UNKNOWN_ERROR' as FindingHandoffError['code']);
    });
    const app = createRoutes({}, undefined, {
      start,
    } as unknown as FindingHandoffService);

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/handoffs`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'github' }),
      },
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'HANDOFF_OPERATION_FAILED' },
    });
  });

  it('rejects syncing a work item that does not belong to the finding', async () => {
    const current = sampleWorkItem({ findingId: 'fnd-other' });
    const app = createRoutes(
      {},
      undefined,
      undefined,
      new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      { get: vi.fn(async () => current) },
      { syncOne: vi.fn() } as Pick<FindingWorkItemSyncService, 'syncOne'>,
    );

    const response = await app.request(
      `${DEFAULT_PROJECT_API_PATH}/diagnostics/findings/fnd-1/work-items/fwi-1/sync`,
      { method: 'POST' },
    );

    expect(response.status).toBe(404);
  });
});

function sampleValidConfiguration(): DiagnosticRuleConfiguration {
  return {
    keywords: ['timeout'],
    minSignalScore: 0.5,
    minDiagnosticConfidence: 0.7,
    reviewerDiscoveryPolicy: 'whole_trajectory',
    reviewModel: 'frontier-judge',
    signalOverrides: {},
  };
}

function createRoutes(
  storeOverrides: Partial<FindingStore> = {},
  ruleServiceOverrides?: Partial<DiagnosticRuleService>,
  findingHandoffService?: FindingHandoffService,
  authResolver: AuthResolver = new SingleTenantAuthResolver({
    organizationId: TEST_ORGANIZATION_ID,
    projectId: TEST_PROJECT_ID,
  }),
  workItemStoreOverrides: Partial<FindingWorkItemStore> = {},
  findingWorkItemSyncService?: Pick<FindingWorkItemSyncService, 'syncOne'>,
) {
  const findingStore = {
    recordFindingAnalysis: vi.fn(async () => []),
    upsertFinding: vi.fn(),
    listFindings: vi.fn(async () => findingPage([])),
    getFindingFilterCounts: vi.fn(async () => ({
      byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
      bySeverity: {},
      byStage: {},
    })),
    getFinding: vi.fn(async () => null),
    getFindingStats: vi.fn(async () => ({
      start_ms: 0,
      end_ms: 1,
      bucket_ms: 1,
      buckets: [],
    })),
    updateFinding: vi.fn(),
    listCurrentCausalRelations: vi.fn(async () => []),
    getReviewHistory: vi.fn(async () => []),
    ...storeOverrides,
  } as unknown as FindingStore;
  return createDiagnosticsRoutes({
    authResolver,
    findingStore,
    findingWorkItemStore: {
      createHandoff: vi.fn(),
      getHandoff: vi.fn(async () => null),
      getCurrentHandoffForFinding: vi.fn(async () => null),
      listCurrentHandoffsForFindingIds: vi.fn(async () => []),
      claimHandoff: vi.fn(),
      completeHandoff: vi.fn(),
      failHandoff: vi.fn(),
      abandonHandoff: vi.fn(),
      get: vi.fn(async () => null),
      getPrimaryForFinding: vi.fn(async () => null),
      listPrimaryForFindingIds: vi.fn(async () => []),
      listForFinding: vi.fn(async () => []),
      listSyncable: vi.fn(async () => []),
      updateSnapshot: vi.fn(),
      markSyncError: vi.fn(),
      ...workItemStoreOverrides,
    } as unknown as FindingWorkItemStore,
    ...(ruleServiceOverrides
      ? { ruleService: ruleServiceOverrides as unknown as DiagnosticRuleService }
      : {}),
    ...(findingHandoffService ? { findingHandoffService } : {}),
    ...(findingWorkItemSyncService ? { findingWorkItemSyncService } : {}),
  });
}

function sampleWorkItem(overrides: Partial<FindingWorkItem> = {}): FindingWorkItem {
  return {
    id: 'fwi-1',
    handoffId: 'fh-1',
    findingId: 'fnd-1',
    provider: 'github',
    destination: { owner: 'acme', repo: 'app', issueNumber: '42' },
    externalId: '42',
    externalKey: 'acme/app#42',
    url: 'https://github.com/acme/app/issues/42',
    status: 'todo',
    nativeStatusId: 'open',
    nativeStatusName: 'Open',
    syncStatus: 'synced',
    remoteUpdatedAt: 1,
    lastSyncedAt: 1,
    lastError: null,
    isPrimary: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function apiKeyResolver(capabilities: readonly ApiKeyCapability[]): AuthResolver {
  return {
    async resolve(): Promise<RequestContext> {
      return {
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
        actor: {
          type: 'api_key',
          apiKeyId: 'key-1',
          apiKeyCapabilities: capabilities,
          apiKeyScope: {
            type: 'project',
            orgId: TEST_ORGANIZATION_ID,
            projectId: TEST_PROJECT_ID,
          },
        },
      };
    },
  };
}

describe('POST /v1/projects/:projectId/diagnostics/rules/:ruleId/dry-run', () => {
  function dryRunPath(ruleId: string): string {
    return `${DEFAULT_PROJECT_API_PATH}/diagnostics/rules/${ruleId}/dry-run`;
  }

  function postDryRun(app: ReturnType<typeof createRoutes>, ruleId: string, body: unknown) {
    return app.request(dryRunPath(ruleId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('returns the scoped deterministic observation DTO for a firing sample', async () => {
    const definition = BUILTIN_DIAGNOSTIC_RULES.find((rule) => rule.key === 'runtime-reliability')!;
    const ruleId = hashBuiltinDiagnosticRuleId(TEST_PROJECT_ID, definition.key);
    const app = createRoutes();

    const response = await postDryRun(app, ruleId, {
      messages: [
        { role: 'user', content: 'Summarize the build output.' },
        {
          role: 'assistant',
          content: 'The result is \uFFFD\uFFFD\uFFFD and the output was corrupted.',
        },
      ],
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      ruleId: string;
      categoryKeys: string[];
      deterministic: boolean;
      totals: { published: number; withheld: number; cues: number };
      observations: Array<Record<string, unknown>>;
    };
    expect(payload.ruleId).toBe(ruleId);
    expect(payload.deterministic).toBe(true);
    expect(payload.categoryKeys).toEqual(definition.categoryKeys);
    expect(payload.totals.published).toBeGreaterThanOrEqual(1);
    expect(payload.observations).toHaveLength(payload.totals.published + payload.totals.withheld);
    expect(payload.observations.some((obs) => obs.categoryKey === 'incoherent-answer')).toBe(true);
    for (const observation of payload.observations) {
      expect(definition.categoryKeys).toContain(observation.categoryKey);
    }
  });

  it('returns 404 with DIAGNOSTIC_RULE_NOT_FOUND for an unknown rule id', async () => {
    const app = createRoutes();
    const response = await postDryRun(app, 'dgrl-does-not-exist', {
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'DIAGNOSTIC_RULE_NOT_FOUND' },
    });
  });

  it('returns 400 for empty or malformed messages', async () => {
    const ruleId = hashBuiltinDiagnosticRuleId(TEST_PROJECT_ID, BUILTIN_DIAGNOSTIC_RULES[0]!.key);
    const app = createRoutes();

    const empty = await postDryRun(app, ruleId, { messages: [] });
    expect(empty.status).toBe(400);
    await expect(empty.json()).resolves.toMatchObject({ error: { code: 'INVALID_RULE_DRY_RUN' } });

    const badRole = await postDryRun(app, ruleId, {
      messages: [{ role: 'human', content: 'hello' }],
    });
    expect(badRole.status).toBe(400);

    const missing = await postDryRun(app, ruleId, {});
    expect(missing.status).toBe(400);
  });
});
