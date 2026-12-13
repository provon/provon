import type {
  CreateWebhookDeliveryInput,
  CreateWebhookEndpointInput,
  RecordWebhookDeliveryAttemptInput,
  UpdateWebhookEndpointInput,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
} from '@provon/meta-store/webhooks/types';
import type { WebhookStore } from '@provon/meta-store/webhooks/webhook-store';

/** In-memory WebhookStore for API-layer tests; SQL behavior lives in store tests. */
export class MemoryWebhookStore implements WebhookStore {
  endpoints = new Map<string, WebhookEndpointRecord>();
  deliveries = new Map<string, WebhookDeliveryRecord>();

  async createEndpoint(projectId: string, input: CreateWebhookEndpointInput) {
    const record: WebhookEndpointRecord = { projectId, ...input };
    this.endpoints.set(`${projectId}:${input.id}`, record);
    return record;
  }
  async listEndpoints(projectId: string) {
    return [...this.endpoints.values()].filter((e) => e.projectId === projectId);
  }
  async getEndpoint(projectId: string, id: string) {
    return this.endpoints.get(`${projectId}:${id}`) ?? null;
  }
  async updateEndpoint(projectId: string, id: string, input: UpdateWebhookEndpointInput) {
    const key = `${projectId}:${id}`;
    const current = this.endpoints.get(key);
    if (!current) return null;
    const updated = { ...current, ...input };
    this.endpoints.set(key, updated);
    return updated;
  }
  async deleteEndpoint(projectId: string, id: string) {
    const key = `${projectId}:${id}`;
    const existed = this.endpoints.delete(key);
    for (const [dkey, delivery] of this.deliveries) {
      if (delivery.projectId === projectId && delivery.endpointId === id)
        this.deliveries.delete(dkey);
    }
    return existed;
  }
  async insertDelivery(projectId: string, input: CreateWebhookDeliveryInput) {
    for (const d of this.deliveries.values()) {
      if (
        d.projectId === projectId &&
        d.endpointId === input.endpointId &&
        d.eventId === input.eventId
      ) {
        return null;
      }
    }
    const record: WebhookDeliveryRecord = {
      projectId,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: input.now + (input.claimLeaseMs ?? 0),
      ...input,
    };
    this.deliveries.set(`${projectId}:${input.id}`, record);
    return record;
  }
  async claimDueDeliveries(now: number, limit: number, leaseMs: number) {
    const due = [...this.deliveries.values()]
      .filter((d) => d.status === 'pending' && d.nextAttemptAt <= now)
      .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
      .slice(0, limit);
    for (const delivery of due) {
      delivery.nextAttemptAt = now + leaseMs;
      delivery.updatedAt = now;
    }
    return due;
  }
  async recordAttempt(projectId: string, id: string, input: RecordWebhookDeliveryAttemptInput) {
    const record = this.deliveries.get(`${projectId}:${id}`);
    if (!record) return;
    // Mirror the SQL optimistic fence: a stale writer whose observed attempt
    // counter no longer matches the row must not overwrite a requeue/newer run.
    if (record.attempts !== input.expectedAttempts) return;
    record.status = input.status;
    record.attempts = input.attempts;
    record.nextAttemptAt = input.nextAttemptAt;
    record.lastStatusCode = input.statusCode;
    record.lastError = input.error;
    record.deliveredAt = input.deliveredAt;
    record.updatedAt = input.now;
  }
  async listDeliveries(projectId: string) {
    return [...this.deliveries.values()].filter((d) => d.projectId === projectId);
  }
  async getDelivery(projectId: string, id: string) {
    return this.deliveries.get(`${projectId}:${id}`) ?? null;
  }
  async requeueDelivery(projectId: string, id: string, now: number) {
    const record = this.deliveries.get(`${projectId}:${id}`);
    if (record) {
      record.status = 'pending';
      record.attempts = 0;
      record.nextAttemptAt = now;
      record.updatedAt = now;
    }
    return record ?? null;
  }
  async makePendingDeliveriesDue(projectId: string, endpointId: string, now: number) {
    for (const delivery of this.deliveries.values()) {
      if (
        delivery.projectId === projectId &&
        delivery.endpointId === endpointId &&
        delivery.status === 'pending'
      ) {
        delivery.nextAttemptAt = now;
        delivery.updatedAt = now;
      }
    }
  }
}
