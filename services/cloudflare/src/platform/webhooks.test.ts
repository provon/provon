import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Finding } from '@provon/diagnostics/findings/finding';
import { createWorkerWebhookRuntime } from './webhooks.js';

function uniq(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

async function seedProject(): Promise<string> {
  const db = env.PROVON_META_DB;
  const orgId = uniq('org');
  const projectId = uniq('proj');
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
              VALUES (?, ?, ?, 'standard', ?, ?)`,
    )
    .bind(orgId, uniq('slug'), 'Webhook CF Test', now, now)
    .run();
  await db
    .prepare(
      `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
              VALUES (?, ?, ?, 'Webhook CF Test', ?, ?)`,
    )
    .bind(projectId, orgId, uniq('pslug'), now, now)
    .run();
  return projectId;
}

function sampleFinding(): Finding {
  return {
    id: uniq('finding'),
    title: 'CF webhook finding',
    summary: null,
    evidenceRefs: [],
    confidence: 0.9,
    rootCauseSummary: null,
    suggestedFix: null,
    metadata: {},
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    createdAt: Date.now() - 1000,
    updatedAt: Date.now(),
    clusterFingerprint: uniq('cluster'),
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    score: 0.8,
    firstSeenAt: Date.now() - 5000,
    lastSeenAt: Date.now(),
    conversationOccurrences: [],
    diagnosticAnchor: null,
    evidenceWindow: { startMs: 1, endMs: 2 },
    analysisRevision: 'rev',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: 2,
  } as Finding;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createWorkerWebhookRuntime', () => {
  it('returns undefined when D1 or auth secret bindings are absent', () => {
    expect(createWorkerWebhookRuntime({})).toBeUndefined();
    expect(createWorkerWebhookRuntime({ PROVON_AUTH_SECRET: 'x' })).toBeUndefined();
    expect(createWorkerWebhookRuntime({ PROVON_META_DB: env.PROVON_META_DB })).toBeUndefined();
  });
});

describe('worker webhook D1 delivery path', () => {
  it('enqueues via the finding observer and drains to succeeded on real D1', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const runtime = createWorkerWebhookRuntime({
      PROVON_META_DB: env.PROVON_META_DB,
      PROVON_AUTH_SECRET: 'cf-webhook-test-secret',
    });
    expect(runtime).toBeDefined();
    const projectId = await seedProject();

    await runtime!.service.createEndpoint(projectId, {
      name: 'CF endpoint',
      url: 'https://example.com/hook',
      events: ['finding.created'],
    });

    await runtime!.observer.onFindingChange(projectId, sampleFinding(), 'created');

    const due = await runtime!.service.processDue(10);
    expect(due.processed).toBe(1);
    expect(fetchMock).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get('webhook-id')).toMatch(/^whev/);
    expect(headers.get('webhook-signature')).toMatch(/^v1,/);

    const deliveries = await runtime!.service.listDeliveries(projectId);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.status).toBe('succeeded');
    expect(deliveries[0]?.lastStatusCode).toBe(200);
  });

  it('blocks private destinations by default on the Worker', async () => {
    const runtime = createWorkerWebhookRuntime({
      PROVON_META_DB: env.PROVON_META_DB,
      PROVON_AUTH_SECRET: 'cf-webhook-test-secret',
    });
    const projectId = await seedProject();
    await expect(
      runtime!.service.createEndpoint(projectId, {
        name: 'private',
        url: 'http://127.0.0.1:9000/hook',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_URL' });
  });
});
