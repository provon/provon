/**
 * Persistence-neutral webhook vocabulary. The API layer owns event payload
 * projection and signing; meta-store only stores subscriptions and deliveries.
 */

/** Finding lifecycle events a subscription can opt into. */
export const WEBHOOK_FINDING_EVENTS = ['finding.created', 'finding.updated'] as const;
export type WebhookFindingEvent = (typeof WEBHOOK_FINDING_EVENTS)[number];

/** Synthetic event used by the "send test" action; never a subscription filter. */
export const WEBHOOK_TEST_EVENT = 'webhook.test';

export type WebhookEventType = WebhookFindingEvent | typeof WEBHOOK_TEST_EVENT;

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export interface WebhookEndpointRecord {
  projectId: string;
  id: string;
  name: string;
  url: string;
  /** AES-GCM sealed signing secret; never returned to clients. */
  signingSecretEncrypted: string;
  events: WebhookFindingEvent[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastTestedAt: number | null;
}

export interface WebhookDeliveryRecord {
  projectId: string;
  id: string;
  endpointId: string;
  /** Stable per-occurrence event id shared by every endpoint delivery. */
  eventId: string;
  eventType: WebhookEventType;
  /** Fully formed JSON request body (also the signed bytes). */
  payload: Record<string, unknown>;
  status: WebhookDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number;
  lastStatusCode: number | null;
  lastError: string | null;
  deliveredAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateWebhookEndpointInput {
  id: string;
  name: string;
  url: string;
  signingSecretEncrypted: string;
  events: WebhookFindingEvent[];
  enabled: boolean;
  now: number;
}

export interface UpdateWebhookEndpointInput {
  name?: string;
  url?: string;
  signingSecretEncrypted?: string;
  events?: WebhookFindingEvent[];
  enabled?: boolean;
  lastTestedAt?: number | null;
  now: number;
}

export interface CreateWebhookDeliveryInput {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: WebhookEventType;
  payload: Record<string, unknown>;
  maxAttempts: number;
  now: number;
  /**
   * When set, the row is inserted with nextAttemptAt = now + claimLeaseMs so
   * the inline sender owns it (a background drainer cannot claim it until the
   * lease expires). Normal fan-out rows omit this and are due immediately.
   */
  claimLeaseMs?: number;
}

export interface RecordWebhookDeliveryAttemptInput {
  now: number;
  status: Extract<WebhookDeliveryStatus, 'succeeded' | 'failed' | 'pending'>;
  attempts: number;
  /**
   * Attempts value the caller observed when it claimed/loaded the row. The
   * write is applied only while the stored attempts still match, so a stale
   * drainer cannot overwrite a manual requeue or a newer attempt (optimistic
   * fence without an extra claim token).
   */
  expectedAttempts: number;
  nextAttemptAt: number;
  statusCode: number | null;
  error: string | null;
  deliveredAt: number | null;
}
