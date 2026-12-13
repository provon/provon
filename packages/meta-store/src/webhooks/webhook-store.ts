import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import { webhookDeliveries, webhookEndpoints } from '../schema/index.js';
import type { WebhooksDb } from '../db/scopes.js';
import type {
  CreateWebhookDeliveryInput,
  CreateWebhookEndpointInput,
  RecordWebhookDeliveryAttemptInput,
  UpdateWebhookEndpointInput,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
} from './types.js';

type EndpointRow = typeof webhookEndpoints.$inferSelect;
type DeliveryRow = typeof webhookDeliveries.$inferSelect;

function toEndpoint(row: EndpointRow): WebhookEndpointRecord {
  return {
    projectId: row.projectId,
    id: row.id,
    name: row.name,
    url: row.url,
    signingSecretEncrypted: row.signingSecretEncrypted,
    events: row.eventsJson,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastTestedAt: row.lastTestedAt,
  };
}

function toDelivery(row: DeliveryRow): WebhookDeliveryRecord {
  return {
    projectId: row.projectId,
    id: row.id,
    endpointId: row.endpointId,
    eventId: row.eventId,
    eventType: row.eventType,
    payload: row.payloadJson,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface WebhookStore {
  createEndpoint(
    projectId: string,
    input: CreateWebhookEndpointInput,
  ): Promise<WebhookEndpointRecord>;
  listEndpoints(projectId: string): Promise<WebhookEndpointRecord[]>;
  getEndpoint(projectId: string, endpointId: string): Promise<WebhookEndpointRecord | null>;
  updateEndpoint(
    projectId: string,
    endpointId: string,
    input: UpdateWebhookEndpointInput,
  ): Promise<WebhookEndpointRecord | null>;
  deleteEndpoint(projectId: string, endpointId: string): Promise<boolean>;

  /** Idempotent fan-out row; returns null when the (endpoint, event) pair exists. */
  insertDelivery(
    projectId: string,
    input: CreateWebhookDeliveryInput,
  ): Promise<WebhookDeliveryRecord | null>;
  /**
   * Atomically claims the oldest due pending rows by pushing their
   * nextAttemptAt out to the claim lease. The conditional UPDATE means two
   * drainers cannot claim the same row; a crashed claim becomes due again
   * after leaseMs.
   */
  claimDueDeliveries(now: number, limit: number, leaseMs: number): Promise<WebhookDeliveryRecord[]>;
  recordAttempt(
    projectId: string,
    deliveryId: string,
    input: RecordWebhookDeliveryAttemptInput,
  ): Promise<void>;
  listDeliveries(
    projectId: string,
    options?: { endpointId?: string; limit?: number },
  ): Promise<WebhookDeliveryRecord[]>;
  getDelivery(projectId: string, deliveryId: string): Promise<WebhookDeliveryRecord | null>;
  requeueDelivery(
    projectId: string,
    deliveryId: string,
    now: number,
  ): Promise<WebhookDeliveryRecord | null>;
  /** Makes every pending delivery of an endpoint due immediately (e.g. re-enable). */
  makePendingDeliveriesDue(projectId: string, endpointId: string, now: number): Promise<void>;
}

export class DrizzleWebhookStore implements WebhookStore {
  constructor(private readonly db: WebhooksDb) {}

  async createEndpoint(
    projectId: string,
    input: CreateWebhookEndpointInput,
  ): Promise<WebhookEndpointRecord> {
    const row = await this.db
      .insert(webhookEndpoints)
      .values({
        projectId,
        id: input.id,
        name: input.name,
        url: input.url,
        signingSecretEncrypted: input.signingSecretEncrypted,
        eventsJson: input.events,
        enabled: input.enabled,
        lastTestedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();
    // projectId is part of the input contract; the spread above keeps the
    // insert values explicit while satisfying the not-null column.
    const inserted = row[0];
    if (!inserted) throw new Error('Failed to create webhook endpoint');
    return toEndpoint(inserted);
  }

  async listEndpoints(projectId: string): Promise<WebhookEndpointRecord[]> {
    const rows = await this.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.projectId, projectId))
      .orderBy(webhookEndpoints.createdAt);
    return rows.map(toEndpoint);
  }

  async getEndpoint(projectId: string, endpointId: string): Promise<WebhookEndpointRecord | null> {
    const rows = await this.db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.projectId, projectId), eq(webhookEndpoints.id, endpointId)))
      .limit(1);
    return rows[0] ? toEndpoint(rows[0]) : null;
  }

  async updateEndpoint(
    projectId: string,
    endpointId: string,
    input: UpdateWebhookEndpointInput,
  ): Promise<WebhookEndpointRecord | null> {
    const values: Record<string, unknown> = { updatedAt: input.now };
    if (input.name !== undefined) values.name = input.name;
    if (input.url !== undefined) values.url = input.url;
    if (input.signingSecretEncrypted !== undefined) {
      values.signingSecretEncrypted = input.signingSecretEncrypted;
    }
    if (input.events !== undefined) values.eventsJson = input.events;
    if (input.enabled !== undefined) values.enabled = input.enabled;
    if (input.lastTestedAt !== undefined) values.lastTestedAt = input.lastTestedAt;

    const rows = await this.db
      .update(webhookEndpoints)
      .set(values)
      .where(and(eq(webhookEndpoints.projectId, projectId), eq(webhookEndpoints.id, endpointId)))
      .returning();
    return rows[0] ? toEndpoint(rows[0]) : null;
  }

  async deleteEndpoint(projectId: string, endpointId: string): Promise<boolean> {
    await this.db
      .delete(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.projectId, projectId),
          eq(webhookDeliveries.endpointId, endpointId),
        ),
      );
    const rows = await this.db
      .delete(webhookEndpoints)
      .where(and(eq(webhookEndpoints.projectId, projectId), eq(webhookEndpoints.id, endpointId)))
      .returning({ id: webhookEndpoints.id });
    return rows.length > 0;
  }

  async insertDelivery(
    projectId: string,
    input: CreateWebhookDeliveryInput,
  ): Promise<WebhookDeliveryRecord | null> {
    const rows = await this.db
      .insert(webhookDeliveries)
      .values({
        projectId,
        id: input.id,
        endpointId: input.endpointId,
        eventId: input.eventId,
        eventType: input.eventType,
        payloadJson: input.payload,
        status: 'pending',
        attempts: 0,
        maxAttempts: input.maxAttempts,
        nextAttemptAt: input.now + (input.claimLeaseMs ?? 0),
        lastStatusCode: null,
        lastError: null,
        deliveredAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning();
    return rows[0] ? toDelivery(rows[0]) : null;
  }

  async claimDueDeliveries(
    now: number,
    limit: number,
    leaseMs: number,
  ): Promise<WebhookDeliveryRecord[]> {
    const dueCondition = and(
      eq(webhookDeliveries.status, 'pending'),
      lte(webhookDeliveries.nextAttemptAt, now),
    );
    // One conditional UPDATE both selects and claims. Re-checking the due
    // predicate on the outer statement ensures a concurrent drainer's claim
    // (which moved nextAttemptAt forward) is not claimed twice.
    const rows = await this.db
      .update(webhookDeliveries)
      .set({ nextAttemptAt: now + leaseMs, updatedAt: now })
      .where(
        and(
          dueCondition,
          inArray(
            webhookDeliveries.id,
            this.db
              .select({ id: webhookDeliveries.id })
              .from(webhookDeliveries)
              .where(dueCondition)
              .orderBy(asc(webhookDeliveries.nextAttemptAt))
              .limit(limit),
          ),
        ),
      )
      .returning();
    return rows.map(toDelivery);
  }

  async recordAttempt(
    projectId: string,
    deliveryId: string,
    input: RecordWebhookDeliveryAttemptInput,
  ): Promise<void> {
    await this.db
      .update(webhookDeliveries)
      .set({
        status: input.status,
        attempts: input.attempts,
        nextAttemptAt: input.nextAttemptAt,
        lastStatusCode: input.statusCode,
        lastError: input.error,
        deliveredAt: input.deliveredAt,
        updatedAt: input.now,
      })
      // Optimistic fence: only the drainer that still owns the attempt counter
      // it claimed may write. A manual requeue/reset (or a newer attempt) has
      // changed attempts, so a stale drainer's outcome is discarded instead of
      // overwriting the fresh state.
      .where(
        and(
          eq(webhookDeliveries.projectId, projectId),
          eq(webhookDeliveries.id, deliveryId),
          eq(webhookDeliveries.attempts, input.expectedAttempts),
        ),
      );
  }

  async listDeliveries(
    projectId: string,
    options: { endpointId?: string; limit?: number } = {},
  ): Promise<WebhookDeliveryRecord[]> {
    const conditions = [eq(webhookDeliveries.projectId, projectId)];
    if (options.endpointId) conditions.push(eq(webhookDeliveries.endpointId, options.endpointId));
    const rows = await this.db
      .select()
      .from(webhookDeliveries)
      .where(and(...conditions))
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(options.limit ?? 50);
    return rows.map(toDelivery);
  }

  async getDelivery(projectId: string, deliveryId: string): Promise<WebhookDeliveryRecord | null> {
    const rows = await this.db
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.projectId, projectId), eq(webhookDeliveries.id, deliveryId)))
      .limit(1);
    return rows[0] ? toDelivery(rows[0]) : null;
  }

  async requeueDelivery(
    projectId: string,
    deliveryId: string,
    now: number,
  ): Promise<WebhookDeliveryRecord | null> {
    const rows = await this.db
      .update(webhookDeliveries)
      // A manual retry grants a fresh attempt budget; otherwise an exhausted
      // row (attempts === maxAttempts) would terminate after one more try.
      .set({ status: 'pending', attempts: 0, nextAttemptAt: now, updatedAt: now })
      .where(and(eq(webhookDeliveries.projectId, projectId), eq(webhookDeliveries.id, deliveryId)))
      .returning();
    return rows[0] ? toDelivery(rows[0]) : null;
  }

  async makePendingDeliveriesDue(
    projectId: string,
    endpointId: string,
    now: number,
  ): Promise<void> {
    await this.db
      .update(webhookDeliveries)
      .set({ nextAttemptAt: now, updatedAt: now })
      .where(
        and(
          eq(webhookDeliveries.projectId, projectId),
          eq(webhookDeliveries.endpointId, endpointId),
          eq(webhookDeliveries.status, 'pending'),
        ),
      );
  }
}
