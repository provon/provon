import { describe, expect, it, vi } from 'vitest';
import type { Finding } from '@provon/diagnostics/findings/finding';
import { verifyWebhookSignature } from './signing.js';
import { WebhookService, webhookClaimLeaseMs } from './service.js';
import { MemoryWebhookStore } from './__mocks__/memory-webhook-store.js';

const PROJECT_ID = 'project-1';
let NOW = 1_700_000_000_000;

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'dgfn1',
    title: 'Tool error loop',
    summary: 'Agent repeated a failing tool.',
    evidenceRefs: [],
    confidence: 0.9,
    rootCauseSummary: null,
    suggestedFix: 'Stop retrying and surface the error.',
    metadata: {},
    categoryKey: 'runtime-interruption',
    admissionSource: 'deterministic',
    createdAt: NOW - 1000,
    updatedAt: NOW,
    clusterFingerprint: 'cluster-1',
    fingerprintVersion: 'finding-cluster-v1',
    reviewStatus: 'unreviewed',
    dismissalReason: null,
    resolutionStatus: 'unresolved',
    severity: 'high',
    score: 0.8,
    firstSeenAt: NOW - 5000,
    lastSeenAt: NOW,
    conversationOccurrences: [
      { conversationId: 'conv-1', latestTraceId: 'tr-1', detectionTimestamps: [NOW] },
    ],
    diagnosticAnchor: null,
    evidenceWindow: { startMs: 0, endMs: NOW },
    analysisRevision: 'rev-1',
    evidenceSnapshotRevision: null,
    evidenceThroughMs: NOW,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
    ...overrides,
  } as Finding;
}

function createService(fetchImpl?: typeof fetch) {
  NOW = 1_700_000_000_000;
  const store = new MemoryWebhookStore();
  const service = new WebhookService({
    store,
    secretKey: 'unit-test-secret',
    now: () => NOW,
    urlPolicy: { allowPrivate: true },
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return { service, store };
}

describe('WebhookService configuration', () => {
  it('creates an endpoint and returns the plaintext secret only once', async () => {
    const { service } = createService();
    const created = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    expect(created.signingSecret).toMatch(/^whsec_/);
    expect(created.events).toEqual(['finding.created', 'finding.updated']);

    const list = await service.listEndpoints(PROJECT_ID);
    expect(list[0]?.signingSecret).toBeUndefined();
  });

  it('rejects invalid URLs and event names', async () => {
    const { service } = createService();
    await expect(
      service.createEndpoint(PROJECT_ID, { name: 'x', url: 'ftp://nope' }),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_URL' });
    await expect(
      service.createEndpoint(PROJECT_ID, {
        name: 'x',
        url: 'https://example.com',
        events: ['nope'],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_EVENTS' });
    await expect(
      service.createEndpoint(PROJECT_ID, { name: '   ', url: 'https://example.com' }),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_INPUT' });
  });
});

describe('WebhookService fan-out and delivery', () => {
  it('fans created/updated events to subscribed enabled endpoints and signs the POST', async () => {
    const received: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      received.push({
        url,
        headers: init.headers as Record<string, string>,
        body: String(init.body),
      });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const { service, store } = createService(fetchImpl);

    const endpoint = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
      events: ['finding.created'],
    });
    // A second endpoint only wants updates; must not receive created.
    await service.createEndpoint(PROJECT_ID, {
      name: 'Other',
      url: 'http://127.0.0.1:9001/hook',
      events: ['finding.updated'],
    });

    const queued = await service.notifyFindingChange(PROJECT_ID, sampleFinding(), 'created');
    expect(queued).toBe(1);
    expect(store.deliveries.size).toBe(1);

    const result = await service.processDue();
    expect(result.processed).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(received[0]!.url).toBe('http://127.0.0.1:9000/hook');

    const headers = received[0]!.headers;
    expect(headers['webhook-id']).toMatch(/^whev/);
    expect(headers['webhook-signature']).toMatch(/^v1,/);
    const body = received[0]!.body;
    const parsed = JSON.parse(body);
    expect(parsed.type).toBe('finding.created');
    expect(parsed.data.finding.id).toBe('dgfn1');
    expect(parsed.data.finding.severity).toBe('high');

    // The captured signature verifies with the plaintext secret.
    await expect(
      verifyWebhookSignature({
        secret: endpoint.signingSecret!,
        id: headers['webhook-id'],
        timestamp: Number(headers['webhook-timestamp']),
        body,
        signatureHeader: headers['webhook-signature'],
      }),
    ).resolves.toBe(true);

    const delivery = [...store.deliveries.values()][0]!;
    expect(delivery.status).toBe('succeeded');
    expect(delivery.attempts).toBe(1);
  });

  it('retries failures with backoff and terminates after max attempts', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('boom', { status: 500 }),
    ) as unknown as typeof fetch;
    const { service, store } = createService(fetchImpl);
    await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    await service.notifyFindingChange(PROJECT_ID, sampleFinding(), 'updated');

    for (let tick = 0; tick < 6; tick += 1) {
      await service.processDue();
      NOW += 24 * 60 * 60 * 1000; // advance past every backoff cap
    }
    const delivery = [...store.deliveries.values()][0]!;
    expect(delivery.status).toBe('failed');
    expect(delivery.attempts).toBe(6);
    expect(delivery.lastStatusCode).toBe(500);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('sends a synchronous test event and records the result', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('ok', { status: 200 }),
    ) as unknown as typeof fetch;
    const { service } = createService(fetchImpl);
    const endpoint = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    const result = await service.sendTest(PROJECT_ID, endpoint.id);
    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.delivery.eventType).toBe('webhook.test');
  });

  it('manual retry resets the attempt budget so the row can retry from attempt one', async () => {
    let healthy = false;
    const fetchImpl = vi.fn(async () =>
      healthy ? new Response('ok', { status: 200 }) : new Response('boom', { status: 500 }),
    ) as unknown as typeof fetch;
    const { service, store } = createService(fetchImpl);
    await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    await service.notifyFindingChange(PROJECT_ID, sampleFinding(), 'updated');

    for (let tick = 0; tick < 6; tick += 1) {
      await service.processDue();
      NOW += 24 * 60 * 60 * 1000;
    }
    const exhausted = [...store.deliveries.values()][0]!;
    expect(exhausted.status).toBe('failed');
    expect(exhausted.attempts).toBe(6);

    const retried = await service.retryDelivery(PROJECT_ID, exhausted.id);
    expect(retried.status).toBe('pending');
    expect(retried.attempts).toBe(0);

    healthy = true;
    await service.processDue();
    const recovered = [...store.deliveries.values()][0]!;
    expect(recovered.status).toBe('succeeded');
    expect(recovered.attempts).toBe(1);
  });

  it('makes postponed pending deliveries due immediately when the endpoint is re-enabled', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('ok', { status: 200 }),
    ) as unknown as typeof fetch;
    const { service, store } = createService(fetchImpl);
    const endpoint = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    await service.notifyFindingChange(PROJECT_ID, sampleFinding(), 'created');

    await service.updateEndpoint(PROJECT_ID, endpoint.id, { enabled: false });
    await service.processDue();
    const postponed = [...store.deliveries.values()][0]!;
    expect(postponed.status).toBe('pending');
    expect(postponed.nextAttemptAt).toBeGreaterThan(NOW);

    await service.updateEndpoint(PROJECT_ID, endpoint.id, { enabled: true });
    expect([...store.deliveries.values()][0]!.nextAttemptAt).toBe(NOW);

    await service.processDue();
    expect([...store.deliveries.values()][0]!.status).toBe('succeeded');
  });
});

describe('WebhookService batch timing and failure accounting', () => {
  it('stamps each row with its own attempt clock so backoff never lands in the past', async () => {
    const fetchStartTimes: number[] = [];
    const fetchImpl = vi.fn(async () => {
      fetchStartTimes.push(NOW);
      NOW += 10_000; // each attempt consumes the production timeout ceiling
      return new Response('boom', { status: 500 });
    }) as unknown as typeof fetch;
    const { service, store } = createService(fetchImpl);
    const endpoint = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });

    for (let i = 0; i < 5; i += 1) {
      await store.insertDelivery(PROJECT_ID, {
        id: `whdl-timing-${i}`,
        endpointId: endpoint.id,
        eventId: `whev-timing-${i}`,
        eventType: 'finding.created',
        payload: { i },
        maxAttempts: 6,
        now: NOW,
      });
    }

    const batchStart = NOW;
    await service.processDue(50);

    const rows = [...store.deliveries.values()].sort((a, b) => a.id.localeCompare(b.id));
    expect(rows).toHaveLength(5);
    rows.forEach((row, i) => {
      // Fetch starts at batchStart + i*10s; the mock advances the clock 10s,
      // then completion bookkeeping adds the 30s first backoff tier.
      expect(fetchStartTimes[i]).toBe(batchStart + i * 10_000);
      expect(row.nextAttemptAt).toBe(fetchStartTimes[i]! + 10_000 + 30_000);
    });
    // The old frozen-clock implementation gave every row the same timestamp.
    const distinct = new Set(rows.map((row) => row.nextAttemptAt));
    expect(distinct.size).toBe(5);
  });

  it('keeps an inline test delivery out of the drainer while the POST is in flight', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => {};
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const fetchImpl = vi.fn(async () => {
      entered();
      await gate;
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const { service } = createService(fetchImpl);
    const endpoint = await service.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });

    const testPromise = service.sendTest(PROJECT_ID, endpoint.id);
    await enteredPromise;

    // The background drainer must not claim the leased test row.
    const drain = await service.processDue();
    expect(drain.processed).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    release();
    const result = await testPromise;
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('terminates a row whose secret cannot be unsealed instead of retrying forever', async () => {
    NOW = 1_700_000_000_000;
    const store = new MemoryWebhookStore();
    const writer = new WebhookService({
      store,
      secretKey: 'writer-key',
      now: () => NOW,
      urlPolicy: { allowPrivate: true },
    });
    const endpoint = await writer.createEndpoint(PROJECT_ID, {
      name: 'Ops',
      url: 'http://127.0.0.1:9000/hook',
    });
    await store.insertDelivery(PROJECT_ID, {
      id: 'whdl-poison',
      endpointId: endpoint.id,
      eventId: 'whev-poison',
      eventType: 'finding.created',
      payload: {},
      maxAttempts: 6,
      now: NOW,
    });

    const drainer = new WebhookService({
      store,
      secretKey: 'different-key',
      now: () => NOW,
      urlPolicy: { allowPrivate: true },
    });
    for (let tick = 0; tick < 6; tick += 1) {
      await drainer.processDue();
      NOW += 24 * 60 * 60 * 1000;
    }

    const row = store.deliveries.get(`${PROJECT_ID}:whdl-poison`)!;
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(6);
    expect(row.lastError).toBeTruthy();
  });

  it('derives the claim lease from the batch worst-case duration', () => {
    // Cloudflare's 20-row batch stays on the 5-minute floor.
    expect(webhookClaimLeaseMs(20)).toBe(5 * 60_000);
    // Node's default 50-row batch: 50 * 10s timeout + 30s margin.
    expect(webhookClaimLeaseMs(50)).toBe(50 * 10_000 + 30_000);
    expect(webhookClaimLeaseMs(50)).toBeGreaterThan(5 * 60_000);
  });
});
