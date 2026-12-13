import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { createWebhookRoutes } from './routes.js';
import { WebhookService } from './service.js';
import { MemoryWebhookStore } from './__mocks__/memory-webhook-store.js';

const PROJECT_ID = 'protest';
const PATH = `/v1/projects/${PROJECT_ID}/webhooks`;

function createApp(fetchImpl?: typeof fetch) {
  const store = new MemoryWebhookStore();
  const service = new WebhookService({
    store,
    secretKey: 'route-test-secret',
    now: () => 1_700_000_000_000,
    urlPolicy: { allowPrivate: true },
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const app = createWebhookRoutes({
    service,
    authResolver: new SingleTenantAuthResolver({
      organizationId: 'orgtest',
      projectId: PROJECT_ID,
    }),
  });
  return { app, service, store };
}

describe('webhook routes', () => {
  it('creates, lists, updates and deletes endpoints', async () => {
    const { app } = createApp();

    const created = await app.request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ops', url: 'http://127.0.0.1:9000/hook' }),
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.webhook.signingSecret).toMatch(/^whsec_/);
    const id = createdBody.webhook.id as string;

    const list = await app.request(PATH);
    expect(list.status).toBe(200);
    const listBody = await list.json();
    expect(listBody.webhooks).toHaveLength(1);
    expect(listBody.webhooks[0].signingSecret).toBeUndefined();

    const patched = await app.request(`${PATH}/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patched.status).toBe(200);
    expect((await patched.json()).webhook.enabled).toBe(false);

    const removed = await app.request(`${PATH}/${id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    const afterDelete = await (await app.request(PATH)).json();
    expect(afterDelete).toEqual({ webhooks: [] });
  });

  it('returns 400 for an invalid URL and 404 for a missing endpoint', async () => {
    const { app } = createApp();
    const bad = await app.request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', url: 'not-a-url' }),
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe('INVALID_WEBHOOK_URL');

    const missing = await app.request(`${PATH}/whep_missing`);
    expect(missing.status).toBe(404);
  });

  it('runs a synchronous test delivery and records it', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('ok', { status: 200 }),
    ) as unknown as typeof fetch;
    const { app } = createApp(fetchImpl);
    const created = await app.request(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ops', url: 'http://127.0.0.1:9000/hook' }),
    });
    const id = (await created.json()).webhook.id as string;

    const test = await app.request(`${PATH}/${id}/test`, { method: 'POST' });
    expect(test.status).toBe(200);
    const body = await test.json();
    expect(body.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const deliveries = await app.request(`${PATH}/${id}/deliveries`);
    const deliveriesBody = await deliveries.json();
    expect(deliveriesBody.deliveries[0].eventType).toBe('webhook.test');
  });

  it('rejects requests for another project path', async () => {
    const { app } = createApp();
    const response = await app.request('/v1/projects/other/webhooks');
    expect(response.status).toBe(403);
  });

  it('retry only accepts a delivery that belongs to the webhook in the path', async () => {
    const { app, service, store } = createApp();
    const first = await service.createEndpoint(PROJECT_ID, {
      name: 'A',
      url: 'http://127.0.0.1:9000/a',
    });
    const second = await service.createEndpoint(PROJECT_ID, {
      name: 'B',
      url: 'http://127.0.0.1:9001/b',
    });
    await store.insertDelivery(PROJECT_ID, {
      id: 'whdl-cross',
      endpointId: first.id,
      eventId: 'whev-cross',
      eventType: 'finding.created',
      payload: {},
      maxAttempts: 6,
      now: 1,
    });

    const wrongParent = await app.request(`${PATH}/${second.id}/deliveries/whdl-cross/retry`, {
      method: 'POST',
    });
    expect(wrongParent.status).toBe(404);

    const rightParent = await app.request(`${PATH}/${first.id}/deliveries/whdl-cross/retry`, {
      method: 'POST',
    });
    expect(rightParent.status).toBe(200);
  });
});
