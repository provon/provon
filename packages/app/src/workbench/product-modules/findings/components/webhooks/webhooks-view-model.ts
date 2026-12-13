import type { WebhookDeliveryStatus, WebhookEventType } from '$lib/api/webhooks';
import type { BadgeVariant } from '$lib/components/ui/badge';

export const EVENT_LABELS: Record<WebhookEventType | 'webhook.test', string> = {
  'finding.created': 'Finding created',
  'finding.updated': 'Finding updated',
  'webhook.test': 'Test',
};

export function eventLabel(type: string): string {
  return EVENT_LABELS[type as WebhookEventType] ?? type;
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'muted';

export function deliveryStatusTone(status: WebhookDeliveryStatus): StatusTone {
  if (status === 'succeeded') return 'success';
  if (status === 'failed') return 'danger';
  return 'warning';
}

export function deliveryStatusLabel(status: WebhookDeliveryStatus, attempts: number): string {
  if (status === 'succeeded') return 'Delivered';
  if (status === 'failed') return 'Failed';
  return attempts > 0 ? 'Retrying' : 'Pending';
}

export function deliveryStatusBadgeVariant(status: WebhookDeliveryStatus): BadgeVariant {
  if (status === 'succeeded') return 'success';
  if (status === 'failed') return 'error';
  return 'warning';
}

/** Compact relative time for delivery history. */
export function relativeTime(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!timestampMs) return 'never';
  const diff = Math.max(0, nowMs - timestampMs);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return 'just now';
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 30 * day) return `${Math.floor(diff / day)}d ago`;
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export function absoluteTime(timestampMs: number | null | undefined): string {
  if (!timestampMs) return '—';
  return new Date(timestampMs).toLocaleString();
}

/** Basic client-side URL sanity; server remains authoritative. */
export function isValidWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
