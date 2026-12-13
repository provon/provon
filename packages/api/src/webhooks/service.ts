import { decryptSecret, encryptSecret } from '@provon/auth/crypto/secret-sealing';
import type { Finding } from '@provon/diagnostics/findings/finding';
import type { FindingChangeObserver } from '@provon/meta-store/findings/finding-change-observer';
import {
  WEBHOOK_FINDING_EVENTS,
  type WebhookFindingEvent,
  type WebhookDeliveryRecord,
  type WebhookEndpointRecord,
} from '@provon/meta-store/webhooks/types';
import type { WebhookStore } from '@provon/meta-store/webhooks/webhook-store';
import { deliverWebhook, WEBHOOK_TIMEOUT_MS, type WebhookDeliveryResult } from './delivery.js';
import { buildFindingEvent, buildTestEvent } from './payload.js';
import { generateWebhookSecret } from './signing.js';
import { assertWebhookDestinationAllowed, WebhookUrlError, type WebhookUrlPolicy } from './url.js';
import {
  createWebhookDeliveryId,
  createWebhookEndpointId,
  createWebhookEventId,
} from './webhook-ids.js';

const SECRET_NAMESPACE = 'provon-webhook-signing';

/** Total delivery attempts including the first. */
export const WEBHOOK_MAX_ATTEMPTS = 6;
/** Backoff after failed attempt n (1-based), capped at the last entry. */
const RETRY_BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const DISABLED_RECHECK_MS = 60 * 60_000;
const DELIVERY_BATCH_LIMIT = 50;
/**
 * Minimum claim lease for one drain batch. The lease must outlive the whole
 * sequential batch (each POST can take up to WEBHOOK_TIMEOUT_MS), so the
 * effective lease is derived from the batch size via webhookClaimLeaseMs. A
 * crashed claim becomes due again once the lease expires.
 */
const MIN_DELIVERY_CLAIM_MS = 5 * 60_000;
const CLAIM_LEASE_MARGIN_MS = 30_000;
const MAX_ERROR_CHARS = 512;

/** Claim lease covering the worst-case duration of a sequential `limit` batch. */
export function webhookClaimLeaseMs(limit: number): number {
  return Math.max(MIN_DELIVERY_CLAIM_MS, limit * WEBHOOK_TIMEOUT_MS + CLAIM_LEASE_MARGIN_MS);
}

function backoffForAttempt(attempts: number): number {
  return (
    RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)] ??
    RETRY_BACKOFF_MS.at(-1)!
  );
}

function errorDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, MAX_ERROR_CHARS);
}

export class WebhookServiceError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookServiceError';
  }
}

export interface WebhookEndpointView {
  id: string;
  name: string;
  url: string;
  events: WebhookFindingEvent[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastTestedAt: number | null;
  /** Plaintext signing secret only present on create/rotate responses. */
  signingSecret?: string;
}

export interface WebhookDeliveryView {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number;
  lastStatusCode: number | null;
  lastError: string | null;
  deliveredAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type CreateWebhookEndpointInput = Record<string, unknown>;

export type UpdateWebhookEndpointInput = Record<string, unknown>;

export interface WebhookServiceOptions {
  store: WebhookStore;
  /** Deployment secret used to seal endpoint signing secrets. */
  secretKey: string;
  now?: () => number;
  fetchImpl?: typeof fetch;
  urlPolicy?: WebhookUrlPolicy;
}

export class WebhookService {
  private readonly now: () => number;
  private readonly urlPolicy: WebhookUrlPolicy;

  constructor(private readonly options: WebhookServiceOptions) {
    this.now = options.now ?? (() => Date.now());
    this.urlPolicy = options.urlPolicy ?? {};
  }

  // ---------------------------------------------------------------------------
  // Endpoint configuration
  // ---------------------------------------------------------------------------

  async createEndpoint(
    projectId: string,
    input: CreateWebhookEndpointInput,
  ): Promise<WebhookEndpointView> {
    const name = normalizeName(input.name);
    const url = await normalizeUrl(input.url, this.urlPolicy);
    const events = normalizeEvents(input.events);
    const enabled = input.enabled === undefined ? true : normalizeBoolean(input.enabled, 'enabled');
    const id = createWebhookEndpointId();
    const secret = generateWebhookSecret();
    const sealed = await this.sealSecret(id, secret);
    const now = this.now();
    const record = await this.options.store.createEndpoint(projectId, {
      id,
      name,
      url: url.toString(),
      signingSecretEncrypted: sealed,
      events,
      enabled,
      now,
    });
    return toView(record, secret);
  }

  async listEndpoints(projectId: string): Promise<WebhookEndpointView[]> {
    const records = await this.options.store.listEndpoints(projectId);
    return records.map((record) => toView(record));
  }

  async getEndpoint(projectId: string, endpointId: string): Promise<WebhookEndpointRecord> {
    const record = await this.options.store.getEndpoint(projectId, endpointId);
    if (!record)
      throw new WebhookServiceError(404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    return record;
  }

  async updateEndpoint(
    projectId: string,
    endpointId: string,
    input: UpdateWebhookEndpointInput,
  ): Promise<WebhookEndpointView> {
    const existing = await this.getEndpoint(projectId, endpointId);
    const patch: Parameters<WebhookStore['updateEndpoint']>[2] = { now: this.now() };
    if (input.name !== undefined) patch.name = normalizeName(input.name);
    if (input.url !== undefined)
      patch.url = (await normalizeUrl(input.url, this.urlPolicy)).toString();
    if (input.events !== undefined) patch.events = normalizeEvents(input.events);
    if (input.enabled !== undefined) patch.enabled = normalizeBoolean(input.enabled, 'enabled');
    const updated = await this.options.store.updateEndpoint(projectId, endpointId, patch);
    if (!updated)
      throw new WebhookServiceError(404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    // Re-enabling must not leave queued events waiting out the disabled recheck.
    if (patch.enabled === true && existing.enabled === false) {
      await this.options.store.makePendingDeliveriesDue(projectId, endpointId, patch.now);
    }
    return toView(updated);
  }

  async rotateSecret(projectId: string, endpointId: string): Promise<WebhookEndpointView> {
    const existing = await this.getEndpoint(projectId, endpointId);
    const secret = generateWebhookSecret();
    const sealed = await this.sealSecret(existing.id, secret);
    const updated = await this.options.store.updateEndpoint(projectId, endpointId, {
      signingSecretEncrypted: sealed,
      now: this.now(),
    });
    if (!updated)
      throw new WebhookServiceError(404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    return toView(updated, secret);
  }

  async deleteEndpoint(projectId: string, endpointId: string): Promise<void> {
    const deleted = await this.options.store.deleteEndpoint(projectId, endpointId);
    if (!deleted)
      throw new WebhookServiceError(404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
  }

  // ---------------------------------------------------------------------------
  // Testing and delivery history
  // ---------------------------------------------------------------------------

  async sendTest(
    projectId: string,
    endpointId: string,
  ): Promise<{
    delivery: WebhookDeliveryView;
    statusCode: number | null;
    ok: boolean;
    error: string | null;
  }> {
    const endpoint = await this.getEndpoint(projectId, endpointId);
    const now = this.now();
    const event = buildTestEvent({ eventId: createWebhookEventId(), projectId, nowMs: now });
    const body = JSON.stringify(event);
    const deliveryId = createWebhookDeliveryId();
    await this.options.store.insertDelivery(projectId, {
      id: deliveryId,
      endpointId: endpoint.id,
      eventId: event.id,
      eventType: event.type,
      payload: event,
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
      now,
      // The inline send owns this row: keep it out of the drainer's claim set
      // until sendOne records the outcome (or the lease expires after a crash).
      claimLeaseMs: MIN_DELIVERY_CLAIM_MS,
    });
    const delivery = await this.options.store.getDelivery(projectId, deliveryId);
    if (!delivery) throw new Error('Test delivery row was not persisted');
    const secret = await this.openSecret(endpoint);
    const result = await this.sendOne(delivery, endpoint.url, secret, body);
    await this.options.store.updateEndpoint(projectId, endpointId, {
      lastTestedAt: now,
      now,
    });
    return {
      delivery: toDeliveryView((await this.options.store.getDelivery(projectId, deliveryId))!),
      statusCode: result.statusCode,
      ok: result.ok,
      error: result.error,
    };
  }

  async listDeliveries(projectId: string, endpointId?: string): Promise<WebhookDeliveryView[]> {
    if (endpointId) await this.getEndpoint(projectId, endpointId);
    const rows = await this.options.store.listDeliveries(projectId, {
      ...(endpointId ? { endpointId } : {}),
      limit: 100,
    });
    return rows.map(toDeliveryView);
  }

  async retryDelivery(
    projectId: string,
    deliveryId: string,
    endpointId?: string,
  ): Promise<WebhookDeliveryView> {
    const existing = await this.options.store.getDelivery(projectId, deliveryId);
    if (!existing || (endpointId !== undefined && existing.endpointId !== endpointId)) {
      throw new WebhookServiceError(
        404,
        'WEBHOOK_DELIVERY_NOT_FOUND',
        'Webhook delivery not found.',
      );
    }
    const requeued = await this.options.store.requeueDelivery(projectId, deliveryId, this.now());
    if (!requeued) {
      throw new WebhookServiceError(
        404,
        'WEBHOOK_DELIVERY_NOT_FOUND',
        'Webhook delivery not found.',
      );
    }
    return toDeliveryView(requeued);
  }

  // ---------------------------------------------------------------------------
  // Finding event fan-out (invoked by the FindingStore observer)
  // ---------------------------------------------------------------------------

  async notifyFindingChange(
    projectId: string,
    finding: Finding,
    change: 'created' | 'updated',
  ): Promise<number> {
    const eventType = change === 'created' ? 'finding.created' : 'finding.updated';
    const endpoints = (await this.options.store.listEndpoints(projectId)).filter(
      (endpoint) => endpoint.enabled && endpoint.events.includes(eventType),
    );
    if (endpoints.length === 0) return 0;

    const now = this.now();
    const event = buildFindingEvent({
      eventId: createWebhookEventId(),
      projectId,
      type: eventType,
      finding,
      change,
      nowMs: now,
    });
    let queued = 0;
    for (const endpoint of endpoints) {
      const row = await this.options.store.insertDelivery(projectId, {
        id: createWebhookDeliveryId(),
        endpointId: endpoint.id,
        eventId: event.id,
        eventType: event.type,
        payload: event,
        maxAttempts: WEBHOOK_MAX_ATTEMPTS,
        now,
      });
      if (row) queued += 1;
    }
    return queued;
  }

  /**
   * Deliver all due rows. Called by the Node background loop. Failures are
   * persisted with backoff; this method never throws for a single bad row.
   */
  async processDue(limit: number = DELIVERY_BATCH_LIMIT): Promise<{ processed: number }> {
    const claimNow = this.now();
    const due = await this.options.store.claimDueDeliveries(
      claimNow,
      limit,
      webhookClaimLeaseMs(limit),
    );
    let processed = 0;
    for (const delivery of due) {
      try {
        const endpoint = await this.options.store.getEndpoint(
          delivery.projectId,
          delivery.endpointId,
        );
        if (!endpoint) {
          const now = this.now();
          await this.options.store.recordAttempt(delivery.projectId, delivery.id, {
            now,
            status: 'failed',
            attempts: delivery.attempts + 1,
            expectedAttempts: delivery.attempts,
            nextAttemptAt: now,
            statusCode: null,
            error: 'Webhook endpoint no longer exists.',
            deliveredAt: null,
          });
          processed += 1;
          continue;
        }
        if (!endpoint.enabled) {
          const now = this.now();
          await this.options.store.recordAttempt(delivery.projectId, delivery.id, {
            now,
            status: 'pending',
            attempts: delivery.attempts,
            expectedAttempts: delivery.attempts,
            nextAttemptAt: now + DISABLED_RECHECK_MS,
            statusCode: null,
            error: 'Endpoint disabled; delivery postponed.',
            deliveredAt: null,
          });
          processed += 1;
          continue;
        }
        const secret = await this.openSecret(endpoint);
        const body = JSON.stringify(delivery.payload);
        await this.sendOne(delivery, endpoint.url, secret, body);
        processed += 1;
      } catch (error) {
        // A decrypt/store failure must not kill the batch, but the row still
        // needs attempt accounting so a persistently broken row reaches
        // terminal failed instead of being retried forever at pending/0.
        console.error('[webhooks] delivery processing failed', error);
        await this.recordProcessingFailure(delivery, error);
      }
    }
    return { processed };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /**
   * Record a failure that happened before/around the HTTP attempt (e.g. secret
   * unsealing). Mirrors sendOne's attempt/backoff accounting; never throws so
   * a bookkeeping failure cannot escape the batch loop.
   */
  private async recordProcessingFailure(
    delivery: WebhookDeliveryRecord,
    error: unknown,
  ): Promise<void> {
    try {
      const now = this.now();
      const attempts = delivery.attempts + 1;
      const exhausted = attempts >= delivery.maxAttempts;
      await this.options.store.recordAttempt(delivery.projectId, delivery.id, {
        now,
        status: exhausted ? 'failed' : 'pending',
        attempts,
        expectedAttempts: delivery.attempts,
        nextAttemptAt: exhausted ? now : now + backoffForAttempt(attempts),
        statusCode: null,
        error: errorDetail(error),
        deliveredAt: null,
      });
    } catch (recordError) {
      console.error('[webhooks] failed to persist delivery error', recordError);
    }
  }

  private async sendOne(
    delivery: WebhookDeliveryRecord,
    url: string,
    secret: string,
    body: string,
  ): Promise<WebhookDeliveryResult> {
    // Re-validate the destination immediately before sending so an endpoint
    // whose DNS now points at a private address (rebinding/changed record) is
    // not delivered. A guard failure follows the same attempt/backoff path as
    // an HTTP failure instead of escaping the batch or the test endpoint.
    // Time the signature at send start and the attempt bookkeeping at completion
    // using a fresh clock: a long sequential batch must not stamp later rows
    // with the batch-start time (which would put their backoff in the past).
    const timestampSeconds = Math.floor(this.now() / 1000);
    let result: WebhookDeliveryResult;
    try {
      await assertWebhookDestinationAllowed(url, this.urlPolicy);
      result = await deliverWebhook({
        url,
        secret,
        eventId: delivery.eventId,
        timestampSeconds,
        body,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      });
    } catch (error) {
      result = { ok: false, statusCode: null, error: errorDetail(error) };
    }
    const now = this.now();
    const attempts = delivery.attempts + 1;
    if (result.ok) {
      await this.options.store.recordAttempt(delivery.projectId, delivery.id, {
        now,
        status: 'succeeded',
        attempts,
        expectedAttempts: delivery.attempts,
        nextAttemptAt: now,
        statusCode: result.statusCode,
        error: null,
        deliveredAt: now,
      });
      return result;
    }
    const exhausted = attempts >= delivery.maxAttempts;
    await this.options.store.recordAttempt(delivery.projectId, delivery.id, {
      now,
      status: exhausted ? 'failed' : 'pending',
      attempts,
      expectedAttempts: delivery.attempts,
      nextAttemptAt: exhausted ? now : now + backoffForAttempt(attempts),
      statusCode: result.statusCode,
      error: result.error,
      deliveredAt: null,
    });
    return result;
  }

  private sealSecret(endpointId: string, secret: string): Promise<string> {
    return encryptSecret({
      keyMaterial: this.options.secretKey,
      namespace: SECRET_NAMESPACE,
      scope: endpointId,
      secret,
    });
  }

  private openSecret(endpoint: WebhookEndpointRecord): Promise<string> {
    return decryptSecret({
      keyMaterial: this.options.secretKey,
      namespace: SECRET_NAMESPACE,
      scope: endpoint.id,
      encryptedSecret: endpoint.signingSecretEncrypted,
    });
  }
}

/**
 * FindingStore observer adapter. Notification is best-effort: webhook
 * infrastructure must never break Finding persistence, so errors are logged
 * instead of propagated.
 */
export class WebhookFindingObserver implements FindingChangeObserver {
  constructor(private readonly service: WebhookService) {}

  async onFindingChange(
    projectId: string,
    finding: Finding,
    change: 'created' | 'updated',
  ): Promise<void> {
    try {
      await this.service.notifyFindingChange(projectId, finding, change);
    } catch (error) {
      console.error('[webhooks] finding event fan-out failed', error);
    }
  }
}

function toView(record: WebhookEndpointRecord, signingSecret?: string): WebhookEndpointView {
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    events: record.events,
    enabled: record.enabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastTestedAt: record.lastTestedAt,
    ...(signingSecret ? { signingSecret } : {}),
  };
}

function toDeliveryView(record: WebhookDeliveryRecord): WebhookDeliveryView {
  return {
    id: record.id,
    endpointId: record.endpointId,
    eventId: record.eventId,
    eventType: record.eventType,
    status: record.status,
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    nextAttemptAt: record.nextAttemptAt,
    lastStatusCode: record.lastStatusCode,
    lastError: record.lastError,
    deliveredAt: record.deliveredAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function normalizeName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new WebhookServiceError(400, 'INVALID_WEBHOOK_INPUT', 'Webhook name must be a string.');
  }
  const name = value.trim();
  if (name.length < 1 || name.length > 100) {
    throw new WebhookServiceError(
      400,
      'INVALID_WEBHOOK_INPUT',
      'Webhook name must be 1–100 characters.',
    );
  }
  return name;
}

async function normalizeUrl(value: unknown, policy: WebhookUrlPolicy): Promise<URL> {
  if (typeof value !== 'string') {
    throw new WebhookServiceError(400, 'INVALID_WEBHOOK_INPUT', 'Webhook URL must be a string.');
  }
  try {
    return await assertWebhookDestinationAllowed(value.trim(), policy);
  } catch (error) {
    if (error instanceof WebhookUrlError) {
      throw new WebhookServiceError(400, 'INVALID_WEBHOOK_URL', error.message);
    }
    throw error;
  }
}

function normalizeEvents(value: unknown): WebhookFindingEvent[] {
  if (value === undefined) return [...WEBHOOK_FINDING_EVENTS];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new WebhookServiceError(
      400,
      'INVALID_WEBHOOK_INPUT',
      'events must be an array of event names.',
    );
  }
  const allowed = new Set<string>(WEBHOOK_FINDING_EVENTS);
  const events = [...new Set(value as string[])];
  if (events.some((event) => !allowed.has(event))) {
    throw new WebhookServiceError(
      400,
      'INVALID_WEBHOOK_EVENTS',
      `events must be one of: ${WEBHOOK_FINDING_EVENTS.join(', ')}.`,
    );
  }
  return events as WebhookFindingEvent[];
}

function normalizeBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new WebhookServiceError(400, 'INVALID_WEBHOOK_INPUT', `${field} must be a boolean.`);
  }
  return value;
}
