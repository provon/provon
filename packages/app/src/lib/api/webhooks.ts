import { encodePath, type ApiClient } from './client';

export const WEBHOOK_EVENT_TYPES = ['finding.created', 'finding.updated'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events: WebhookEventType[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastTestedAt: number | null;
  /** Present only on create/rotate responses. */
  signingSecret?: string;
}

export type WebhookDeliveryStatus = 'pending' | 'succeeded' | 'failed';

export interface WebhookDelivery {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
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

export interface WebhookTestResult {
  delivery: WebhookDelivery;
  statusCode: number | null;
  ok: boolean;
  error: string | null;
}

export interface WebhookEndpointInput {
  name: string;
  url: string;
  events: WebhookEventType[];
  enabled?: boolean;
}

const BASE = '/webhooks';

export function listWebhooks(client: ApiClient): Promise<{ webhooks: WebhookEndpoint[] }> {
  return client.get(BASE);
}

export function createWebhook(
  client: ApiClient,
  input: WebhookEndpointInput,
): Promise<{ webhook: WebhookEndpoint }> {
  return client.post(BASE, input);
}

export function updateWebhook(
  client: ApiClient,
  id: string,
  input: Partial<WebhookEndpointInput>,
): Promise<{ webhook: WebhookEndpoint }> {
  return client.patch(`${BASE}/${encodePath(id)}`, input);
}

export function deleteWebhook(client: ApiClient, id: string): Promise<{ ok: boolean }> {
  return client.delete(`${BASE}/${encodePath(id)}`);
}

export function rotateWebhookSecret(
  client: ApiClient,
  id: string,
): Promise<{ webhook: WebhookEndpoint }> {
  return client.post(`${BASE}/${encodePath(id)}/rotate-secret`);
}

export function testWebhook(client: ApiClient, id: string): Promise<WebhookTestResult> {
  return client.post(`${BASE}/${encodePath(id)}/test`);
}

export function listWebhookDeliveries(
  client: ApiClient,
  id: string,
): Promise<{ deliveries: WebhookDelivery[] }> {
  return client.get(`${BASE}/${encodePath(id)}/deliveries`);
}

export function retryWebhookDelivery(
  client: ApiClient,
  webhookId: string,
  deliveryId: string,
): Promise<{ delivery: WebhookDelivery }> {
  return client.post(`${BASE}/${encodePath(webhookId)}/deliveries/${encodePath(deliveryId)}/retry`);
}
